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

interface EdgeRgb {
  r: number;
  g: number;
  b: number;
  luma: number;
}

interface BorderStats {
  bgR: number;
  bgG: number;
  bgB: number;
  bgLuma: number;
  darkBg: boolean;
  top: EdgeRgb;
  bottom: EdgeRgb;
  left: EdgeRgb;
  right: EdgeRgb;
  hasGradient: boolean;
}

function medianOfNumbers(arr: number[]): number {
  if (arr.length === 0) return 0;
  arr.sort((a, b) => a - b);
  const mid = arr.length >> 1;
  return arr.length % 2 === 1 ? arr[mid] : 0.5 * (arr[mid - 1] + arr[mid]);
}

function computeHistogramPercentile(
  hist: Uint32Array,
  from: number,
  to: number,
  frac: number
): number {
  const lo = Math.max(0, Math.min(255, Math.floor(from)));
  const hi = Math.max(lo, Math.min(255, Math.ceil(to)));
  let total = 0;
  for (let i = lo; i <= hi; i++) total += hist[i];
  if (total <= 0) return 0.5 * (lo + hi);
  const target = total * Math.max(0, Math.min(1, frac));
  let acc = 0;
  for (let i = lo; i <= hi; i++) {
    acc += hist[i];
    if (acc >= target) return i;
  }
  return hi;
}

function detectBorderStats(
  rgb: Uint8ClampedArray,
  luma: Float32Array,
  w: number,
  h: number
): BorderStats {
  const band = Math.max(1, Math.min(3, Math.floor(Math.min(w, h) * 0.08)));
  const allR: number[] = [];
  const allG: number[] = [];
  const allB: number[] = [];
  const allL: number[] = [];

  const topR: number[] = [];
  const topG: number[] = [];
  const topB: number[] = [];
  const botR: number[] = [];
  const botG: number[] = [];
  const botB: number[] = [];
  const leftR: number[] = [];
  const leftG: number[] = [];
  const leftB: number[] = [];
  const rightR: number[] = [];
  const rightG: number[] = [];
  const rightB: number[] = [];

  for (let y = 0; y < h; y++) {
    const isTop = y < band;
    const isBot = y >= h - band;
    for (let x = 0; x < w; x++) {
      const isLeft = x < band;
      const isRight = x >= w - band;
      if (!isTop && !isBot && !isLeft && !isRight) continue;
      const idx = y * w + x;
      const p = idx * 4;
      const r = rgb[p];
      const g = rgb[p + 1];
      const b = rgb[p + 2];
      allR.push(r);
      allG.push(g);
      allB.push(b);
      allL.push(luma[idx]);
      if (isTop) {
        topR.push(r);
        topG.push(g);
        topB.push(b);
      }
      if (isBot) {
        botR.push(r);
        botG.push(g);
        botB.push(b);
      }
      if (isLeft) {
        leftR.push(r);
        leftG.push(g);
        leftB.push(b);
      }
      if (isRight) {
        rightR.push(r);
        rightG.push(g);
        rightB.push(b);
      }
    }
  }

  const makeEdge = (rs: number[], gs: number[], bs: number[]): EdgeRgb => {
    const r = medianOfNumbers(rs);
    const g = medianOfNumbers(gs);
    const b = medianOfNumbers(bs);
    return { r, g, b, luma: 0.299 * r + 0.587 * g + 0.114 * b };
  };

  const bgR = medianOfNumbers(allR);
  const bgG = medianOfNumbers(allG);
  const bgB = medianOfNumbers(allB);
  const bgLuma = medianOfNumbers(allL);
  const top = makeEdge(topR, topG, topB);
  const bottom = makeEdge(botR, botG, botB);
  const left = makeEdge(leftR, leftG, leftB);
  const right = makeEdge(rightR, rightG, rightB);

  const vGrad = Math.hypot(top.r - bottom.r, top.g - bottom.g, top.b - bottom.b) / 1.73205;
  const hGrad = Math.hypot(left.r - right.r, left.g - right.g, left.b - right.b) / 1.73205;
  const hasGradient = Math.max(vGrad, hGrad) > 16;

  return {
    bgR,
    bgG,
    bgB,
    bgLuma,
    darkBg: bgLuma < 128,
    top,
    bottom,
    left,
    right,
    hasGradient,
  };
}

function pruneEdgeIntrusionNoise(inkMap: Uint8Array, w: number, h: number): void {
  const total = w * h;
  const visited = new Uint8Array(total);
  const qx = new Int32Array(total);
  const qy = new Int32Array(total);

  interface InkComp {
    pixels: number[];
    minX: number;
    maxX: number;
    minY: number;
    maxY: number;
    area: number;
  }

  const comps: InkComp[] = [];
  let totalArea = 0;

  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const start = y * w + x;
      if (inkMap[start] < 104 || visited[start]) continue;
      visited[start] = 1;
      let head = 0;
      let tail = 0;
      qx[tail] = x;
      qy[tail] = y;
      tail++;

      const pixels: number[] = [];
      let minX = x;
      let maxX = x;
      let minY = y;
      let maxY = y;

      while (head < tail) {
        const cx = qx[head];
        const cy = qy[head];
        head++;
        const cidx = cy * w + cx;
        pixels.push(cidx);
        if (cx < minX) minX = cx;
        if (cx > maxX) maxX = cx;
        if (cy < minY) minY = cy;
        if (cy > maxY) maxY = cy;

        for (let dy = -1; dy <= 1; dy++) {
          const ny = cy + dy;
          if (ny < 0 || ny >= h) continue;
          for (let dx = -1; dx <= 1; dx++) {
            if (dx === 0 && dy === 0) continue;
            const nx = cx + dx;
            if (nx < 0 || nx >= w) continue;
            const nidx = ny * w + nx;
            if (visited[nidx] || inkMap[nidx] < 72) continue;
            visited[nidx] = 1;
            qx[tail] = nx;
            qy[tail] = ny;
            tail++;
          }
        }
      }

      totalArea += pixels.length;
      comps.push({ pixels, minX, maxX, minY, maxY, area: pixels.length });
    }
  }

  if (comps.length <= 1 || totalArea <= 0) return;

  const marginX = Math.max(2, Math.round(w * 0.12));
  const marginY = Math.max(2, Math.round(h * 0.12));

  // Verify at least one substantial interior component exists before pruning border slivers.
  const hasMainComp = comps.some((c) => c.area >= totalArea * 0.14);
  if (!hasMainComp) return;

  for (const c of comps) {
    if (c.area >= totalArea * 0.085) continue;
    const hugsLeft = c.minX <= 1 && c.maxX <= marginX;
    const hugsRight = c.maxX >= w - 2 && c.minX >= w - 1 - marginX;
    const hugsTop = c.minY <= 1 && c.maxY <= marginY;
    const hugsBottom = c.maxY >= h - 2 && c.minY >= h - 1 - marginY;
    if (hugsLeft || hugsRight || hugsTop || hugsBottom) {
      for (const idx of c.pixels) {
        inkMap[idx] = 0;
      }
    }
  }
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

  const total = workW * workH;
  const rgbFlat = new Uint8ClampedArray(total * 4);
  const luma = new Float32Array(total);

  const extractFlatPixels = () => {
    const rgba = wctx.getImageData(0, 0, workW, workH).data;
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
  };

  // Draw unrotated first so we can sample the true border background color before any rotation,
  // preventing white corner triangles from corrupting dark-background images when rotated.
  wctx.fillStyle = "#ffffff";
  wctx.fillRect(0, 0, workW, workH);
  wctx.drawImage(img, sx, sy, sw, sh, 0, 0, workW, workH);
  extractFlatPixels();
  let border = detectBorderStats(rgbFlat, luma, workW, workH);

  if (Math.abs(opts.rotationDeg) > 0.05) {
    wctx.fillStyle = `rgb(${Math.round(border.bgR)}, ${Math.round(border.bgG)}, ${Math.round(border.bgB)})`;
    wctx.fillRect(0, 0, workW, workH);
    wctx.save();
    wctx.translate(workW / 2, workH / 2);
    wctx.rotate((opts.rotationDeg * Math.PI) / 180);
    wctx.drawImage(img, sx, sy, sw, sh, -workW / 2, -workH / 2, workW, workH);
    wctx.restore();
    extractFlatPixels();
    border = detectBorderStats(rgbFlat, luma, workW, workH);
  }

  const hist = new Uint32Array(256);
  const inverted =
    opts.polarity === "light_on_dark"
      ? true
      : opts.polarity === "dark_on_light"
        ? false
        : border.darkBg;

  // Compute signal map (0..255). In auto mode, use smooth linear background plane when a gradient
  // background is detected plus CIE-weighted perceptual color distance so colored/gradient posters separate cleanly.
  const signal = new Float32Array(total);
  const invW = 1 / Math.max(1, workW - 1);
  const invH = 1 / Math.max(1, workH - 1);

  if (opts.polarity === "auto") {
    for (let y = 0; y < workH; y++) {
      const fy = y * invH;
      const row = y * workW;
      for (let x = 0; x < workW; x++) {
        const idx = row + x;
        const p = idx * 4;
        let bgR = border.bgR;
        let bgG = border.bgG;
        let bgB = border.bgB;
        let bgL = border.bgLuma;
        if (border.hasGradient) {
          const fx = x * invW;
          const vR = border.top.r * (1 - fy) + border.bottom.r * fy;
          const vG = border.top.g * (1 - fy) + border.bottom.g * fy;
          const vB = border.top.b * (1 - fy) + border.bottom.b * fy;
          const hR = border.left.r * (1 - fx) + border.right.r * fx;
          const hG = border.left.g * (1 - fx) + border.right.g * fx;
          const hB = border.left.b * (1 - fx) + border.right.b * fx;
          bgR = 0.5 * (vR + hR);
          bgG = 0.5 * (vG + hG);
          bgB = 0.5 * (vB + hB);
          bgL = 0.299 * bgR + 0.587 * bgG + 0.114 * bgB;
        }
        const dr = rgbFlat[p] - bgR;
        const dg = rgbFlat[p + 1] - bgG;
        const db = rgbFlat[p + 2] - bgB;
        const perceptualDist = Math.sqrt(2 * dr * dr + 4 * dg * dg + 3 * db * db) / 3;
        const lumaDiff = Math.abs(luma[idx] - bgL);
        const val = Math.max(0, Math.min(255, Math.max(lumaDiff, perceptualDist * 0.96)));
        signal[idx] = val;
        hist[Math.round(val)]++;
      }
    }
  } else {
    for (let i = 0; i < total; i++) {
      const val = Math.max(0, Math.min(255, luma[i]));
      signal[i] = val;
      hist[Math.round(val)]++;
    }
  }

  const otsuT = computeOtsuThreshold(hist, total);
  // Estimate foreground & background core levels to debias Otsu area imbalance and adapt anti-aliasing ramp.
  const isHighInk = opts.polarity === "auto" || inverted;
  const lowCore = computeHistogramPercentile(hist, 0, Math.max(0, otsuT - 1), isHighInk ? 0.5 : 0.25);
  const highCore = computeHistogramPercentile(hist, Math.min(255, otsuT), 255, isHighInk ? 0.75 : 0.5);
  const contrastSpan = Math.max(24, highCore - lowCore);

  let usedThreshold: number;
  if (opts.threshold !== null) {
    usedThreshold = Math.max(16, Math.min(240, Math.round(opts.threshold)));
  } else if (contrastSpan > 44) {
    const mid = 0.5 * (lowCore + highCore);
    usedThreshold = Math.max(20, Math.min(235, Math.round(0.42 * otsuT + 0.58 * mid)));
  } else {
    usedThreshold = otsuT;
  }

  // Contrast-adaptive soft ramp preserves subpixel anti-aliased contours while zeroing background JPEG noise.
  const inkMap = new Uint8Array(total);
  const rampHalf = Math.max(10, Math.min(48, Math.round(contrastSpan * 0.21)));
  for (let i = 0; i < total; i++) {
    const val = signal[i];
    const diff = isHighInk ? val - usedThreshold : usedThreshold - val;
    const norm = Math.max(0, Math.min(1, (diff + rampHalf) / (2 * rampHalf)));
    inkMap[i] = Math.round(norm * 255);
  }

  // Prune tiny adjacent-character slivers hugging the outer crop box edges.
  pruneEdgeIntrusionNoise(inkMap, workW, workH);

  // Tight ink bounding box aligned closely to the 50% contour, ignoring isolated 1px speckles.
  let minX = workW;
  let minY = workH;
  let maxX = -1;
  let maxY = -1;

  for (let y = 0; y < workH; y++) {
    for (let x = 0; x < workW; x++) {
      const idx = y * workW + x;
      if (inkMap[idx] < 118) continue;
      let neighbors = 0;
      for (let dy = -1; dy <= 1; dy++) {
        const ny = y + dy;
        if (ny < 0 || ny >= workH) continue;
        for (let dx = -1; dx <= 1; dx++) {
          if (dx === 0 && dy === 0) continue;
          const nx = x + dx;
          if (nx < 0 || nx >= workW) continue;
          if (inkMap[ny * workW + nx] >= 78) neighbors++;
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
        if (inkMap[y * workW + x] >= 92) {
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
  // Upscale cleanly to 128x128 so enlarged overlay/binary inspection stays crisp.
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
    const hiPrev = document.createElement("canvas");
    hiPrev.width = 192;
    hiPrev.height = 192;
    const hctx = hiPrev.getContext("2d");
    if (hctx) {
      hctx.imageSmoothingEnabled = true;
      hctx.imageSmoothingQuality = "high";
      hctx.drawImage(prevCanvas, 0, 0, 192, 192);
      previewDataUrl = hiPrev.toDataURL("image/png");
    } else {
      previewDataUrl = prevCanvas.toDataURL("image/png");
    }
  }

  // High-resolution tight-cropped reference image for Overlay Diff backdrop.
  // Uses exact 87.5% active box (224 / 256, pad = 16) matching Rust `56 / 64` so vector SVG overlay aligns pixel-for-pixel.
  const rawCanvas = document.createElement("canvas");
  const rawSize = 256;
  const rawPad = 16;
  rawCanvas.width = rawSize;
  rawCanvas.height = rawSize;
  const rctx = rawCanvas.getContext("2d");
  let rawCropDataUrl = "";
  if (rctx) {
    const rawScale = (rawSize - rawPad * 2) / Math.max(tightW, tightH);
    const rw = tightW * rawScale;
    const rh = tightH * rawScale;
    const rx = (rawSize - rw) * 0.5;
    const ry = (rawSize - rh) * 0.5;
    rctx.fillStyle = inverted ? "#111318" : "#f7f8fa";
    rctx.fillRect(0, 0, rawSize, rawSize);
    rctx.imageSmoothingEnabled = true;
    rctx.imageSmoothingQuality = "high";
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
  opts: { polarity: PolarityMode; threshold: number | null; maxBoxes?: number; rotationDeg?: number }
): DetectedBoxRect[] {
  const imgW = img.naturalWidth || img.width;
  const imgH = img.naturalHeight || img.height;
  if (imgW <= 0 || imgH <= 0) return [];

  const maxBoxes = Math.max(1, Math.min(24, opts.maxBoxes ?? 3));
  const maxDim = 480;
  const shortSide = Math.min(imgW, imgH);
  const longSide = Math.max(imgW, imgH);
  // Gently upscale tiny strips (e.g. 171x41) so thin handwriting strokes don't fragment at 1px scale.
  let scale = 1;
  if (shortSide < 72) {
    scale = Math.min(2, 72 / Math.max(1, shortSide));
  }
  if (longSide * scale > maxDim) {
    scale = maxDim / Math.max(1, longSide);
  }
  const workW = Math.max(24, Math.round(imgW * scale));
  const workH = Math.max(24, Math.round(imgH * scale));

  const canvas = document.createElement("canvas");
  canvas.width = workW;
  canvas.height = workH;
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  if (!ctx) return [];

  const total = workW * workH;
  const rgbFlat = new Uint8ClampedArray(total * 4);
  const luma = new Float32Array(total);
  const hist = new Uint32Array(256);

  const readPixels = () => {
    const rgba = ctx.getImageData(0, 0, workW, workH).data;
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
  };

  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, workW, workH);
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(img, 0, 0, workW, workH);
  readPixels();

  let border = detectBorderStats(rgbFlat, luma, workW, workH);
  const rotDeg = opts.rotationDeg ?? 0;
  if (Math.abs(rotDeg) > 0.05) {
    ctx.fillStyle = `rgb(${Math.round(border.bgR)}, ${Math.round(border.bgG)}, ${Math.round(border.bgB)})`;
    ctx.fillRect(0, 0, workW, workH);
    ctx.save();
    ctx.translate(workW / 2, workH / 2);
    ctx.rotate((rotDeg * Math.PI) / 180);
    ctx.drawImage(img, -workW / 2, -workH / 2, workW, workH);
    ctx.restore();
    readPixels();
    border = detectBorderStats(rgbFlat, luma, workW, workH);
  }
  const inverted =
    opts.polarity === "light_on_dark"
      ? true
      : opts.polarity === "dark_on_light"
        ? false
        : border.darkBg;

  const signal = new Float32Array(total);
  const invW = 1 / Math.max(1, workW - 1);
  const invH = 1 / Math.max(1, workH - 1);
  if (opts.polarity === "auto") {
    for (let y = 0; y < workH; y++) {
      const fy = y * invH;
      const row = y * workW;
      for (let x = 0; x < workW; x++) {
        const i = row + x;
        const p = i * 4;
        let bgR = border.bgR;
        let bgG = border.bgG;
        let bgB = border.bgB;
        let bgL = border.bgLuma;
        if (border.hasGradient) {
          const fx = x * invW;
          bgR = 0.5 * (border.top.r * (1 - fy) + border.bottom.r * fy + border.left.r * (1 - fx) + border.right.r * fx);
          bgG = 0.5 * (border.top.g * (1 - fy) + border.bottom.g * fy + border.left.g * (1 - fx) + border.right.g * fx);
          bgB = 0.5 * (border.top.b * (1 - fy) + border.bottom.b * fy + border.left.b * (1 - fx) + border.right.b * fx);
          bgL = 0.299 * bgR + 0.587 * bgG + 0.114 * bgB;
        }
        const dr = rgbFlat[p] - bgR;
        const dg = rgbFlat[p + 1] - bgG;
        const db = rgbFlat[p + 2] - bgB;
        const colorDist = Math.sqrt(2 * dr * dr + 4 * dg * dg + 3 * db * db) / 3;
        const lumaDiff = Math.abs(luma[i] - bgL);
        const val = Math.max(0, Math.min(255, Math.max(lumaDiff, colorDist * 0.96)));
        signal[i] = val;
        hist[Math.round(val)]++;
      }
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
      if (b.minX <= a.maxX + 1 && mergedW <= lineH * 1.32) {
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

    // Pass B: Closest small-gap pair that forms a single CJK/handwriting glyph (e.g. 书 dot, 湖/行/明 radicals)
    let bestPairIdx = -1;
    let bestGap = Number.POSITIVE_INFINITY;
    for (let i = 0; i < boxes.length - 1; i++) {
      const a = boxes[i];
      const b = boxes[i + 1];
      const gap = b.minX - a.maxX - 1;
      const mergedW = Math.max(a.maxX, b.maxX) - Math.min(a.minX, b.minX) + 1;
      if (mergedW > lineH * 1.22) continue;
      const wa = boxWidth(a);
      const wb = boxWidth(b);
      const ha = boxHeight(a);
      const hb = boxHeight(b);
      const minW = Math.min(wa, wb);
      const isTinyDotOrStroke =
        (wa <= lineH * 0.4 && ha <= lineH * 0.45) ||
        (wb <= lineH * 0.4 && hb <= lineH * 0.45);
      const looksLikeRadical = minW <= lineH * 0.58 && gap <= lineH * 0.18;
      const detachedStroke = isTinyDotOrStroke && gap <= lineH * 0.25;
      const tinyInternalGap = gap <= lineH * 0.08;
      if ((looksLikeRadical || detachedStroke || tinyInternalGap) && gap < bestGap) {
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

  // Pick up to `maxBoxes` clearest, highest-complexity full characters, keeping reading order.
  let chosen = candidates;
  if (candidates.length > maxBoxes) {
    const scored = candidates.map((b, idx) => {
      const bw = boxWidth(b);
      const bh = boxHeight(b);
      const ar = bw / Math.max(1, bh);
      const density = b.area / Math.max(1, bw * bh);
      const hScore = Math.min(1, bh / lineH);
      const arScore = Math.exp(-Math.abs(Math.log(Math.max(0.2, ar) / 0.92)) * 1.3);
      const densScore = density >= 0.08 && density <= 0.68 ? 1.0 : 0.45;
      // Stroke complexity proxy: count ink transitions across 3 horizontal & 3 vertical probes.
      let transitions = 0;
      for (const frac of [0.25, 0.5, 0.75]) {
        const py = Math.min(b.maxY, Math.max(b.minY, Math.round(b.minY + (bh - 1) * frac)));
        let prev = 0;
        for (let x = b.minX; x <= b.maxX; x++) {
          const cur = fg[py * workW + x];
          if (cur !== prev) transitions++;
          prev = cur;
        }
        const px = Math.min(b.maxX, Math.max(b.minX, Math.round(b.minX + (bw - 1) * frac)));
        prev = 0;
        for (let y = b.minY; y <= b.maxY; y++) {
          const cur = fg[y * workW + px];
          if (cur !== prev) transitions++;
          prev = cur;
        }
      }
      const complexScore = Math.min(1, transitions / 22);
      // Gently penalize glyphs hugging the outer crop edge (may be partially clipped).
      const hugsEdge = b.minX <= 1 || b.maxX >= workW - 2;
      const edgeMult = hugsEdge ? 0.8 : 1.0;
      return {
        b,
        idx,
        score:
          (hScore * 0.32 + arScore * 0.25 + densScore * 0.15 + complexScore * 0.28) * edgeMult,
      };
    });
    scored.sort((a, b) => b.score - a.score);
    chosen = scored
      .slice(0, maxBoxes)
      .sort((a, b) => a.idx - b.idx)
      .map((s) => s.b);
  }

  return chosen.map((b) => toNormalizedPaddedRect(b, workW, workH));
}

export interface SampledBorderColor {
  r: number;
  g: number;
  b: number;
  darkBg: boolean;
}

/**
 * Samples the median background RGB around the outer border of an image (fast downsampled pass),
 * used to pad screenshots cleanly before OCR so edge-touching glyphs are never clipped.
 */
export function sampleImageBorderColor(img: HTMLImageElement): SampledBorderColor {
  const imgW = img.naturalWidth || img.width;
  const imgH = img.naturalHeight || img.height;
  if (imgW <= 0 || imgH <= 0) return { r: 255, g: 255, b: 255, darkBg: false };

  const scale = Math.min(1, 160 / Math.max(imgW, imgH));
  const w = Math.max(12, Math.round(imgW * scale));
  const h = Math.max(12, Math.round(imgH * scale));
  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  if (!ctx) return { r: 255, g: 255, b: 255, darkBg: false };

  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, w, h);
  ctx.drawImage(img, 0, 0, w, h);
  const rgba = ctx.getImageData(0, 0, w, h).data;
  const total = w * h;
  const rgbFlat = new Uint8ClampedArray(total * 4);
  const luma = new Float32Array(total);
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
  const stats = detectBorderStats(rgbFlat, luma, w, h);
  return {
    r: Math.round(stats.bgR),
    g: Math.round(stats.bgG),
    b: Math.round(stats.bgB),
    darkBg: stats.darkBg,
  };
}

function buildForegroundMaskForRect(
  img: HTMLImageElement,
  rect: DetectedBoxRect,
  opts: { polarity?: PolarityMode; threshold?: number | null; targetDim?: number; pruneEdge?: boolean }
): { fg: Uint8Array; workW: number; workH: number; sx: number; sy: number; sw: number; sh: number } | null {
  const imgW = img.naturalWidth || img.width;
  const imgH = img.naturalHeight || img.height;
  if (imgW <= 0 || imgH <= 0) return null;

  const sx = Math.max(0, Math.min(imgW - 1, rect.x * imgW));
  const sy = Math.max(0, Math.min(imgH - 1, rect.y * imgH));
  const sw = Math.max(4, Math.min(imgW - sx, rect.w * imgW));
  const sh = Math.max(4, Math.min(imgH - sy, rect.h * imgH));

  const targetDim = opts.targetDim ?? 96;
  const scale = Math.max(0.5, Math.min(3, targetDim / Math.max(sw, sh)));
  const workW = Math.max(16, Math.min(480, Math.round(sw * scale)));
  const workH = Math.max(16, Math.min(480, Math.round(sh * scale)));

  const canvas = document.createElement("canvas");
  canvas.width = workW;
  canvas.height = workH;
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  if (!ctx) return null;

  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, workW, workH);
  ctx.drawImage(img, sx, sy, sw, sh, 0, 0, workW, workH);
  const rgba = ctx.getImageData(0, 0, workW, workH).data;
  const total = workW * workH;
  const rgbFlat = new Uint8ClampedArray(total * 4);
  const luma = new Float32Array(total);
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
  const polarity = opts.polarity ?? "auto";
  const inverted =
    polarity === "light_on_dark"
      ? true
      : polarity === "dark_on_light"
        ? false
        : border.darkBg;

  const hist = new Uint32Array(256);
  const signal = new Float32Array(total);
  if (polarity === "auto") {
    for (let i = 0; i < total; i++) {
      const p = i * 4;
      const dr = rgbFlat[p] - border.bgR;
      const dg = rgbFlat[p + 1] - border.bgG;
      const db = rgbFlat[p + 2] - border.bgB;
      const colorDist = Math.sqrt(dr * dr + dg * dg + db * db) / 1.73205;
      const lumaDiff = Math.abs(luma[i] - border.bgLuma);
      const val = Math.max(0, Math.min(255, Math.max(lumaDiff, colorDist * 0.94)));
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
    opts.threshold !== null && opts.threshold !== undefined
      ? Math.max(16, Math.min(240, Math.round(opts.threshold)))
      : computeOtsuThreshold(hist, total);

  const inkMap = new Uint8Array(total);
  const fg = new Uint8Array(total);
  for (let i = 0; i < total; i++) {
    const val = signal[i];
    const isInk =
      polarity === "auto"
        ? val >= usedThreshold
        : inverted
          ? val >= usedThreshold
          : val <= usedThreshold;
    if (isInk) {
      inkMap[i] = 255;
      fg[i] = 1;
    }
  }
  if (opts.pruneEdge) {
    pruneEdgeIntrusionNoise(inkMap, workW, workH);
    for (let i = 0; i < total; i++) {
      fg[i] = inkMap[i] >= 128 ? 1 : 0;
    }
  }

  return { fg, workW, workH, sx, sy, sw, sh };
}

/**
 * Tightens a coarse OCR character bounding box onto the exact glyph ink bounds while
 * keeping a small clean margin for `font_matcher::rasterize_face_glyph`.
 * Intentionally avoids aggressive edge-stroke pruning so dots/hooks/radicals (like 书/丁/彳) stay intact.
 */
export function refineCropBoxToInk(
  img: HTMLImageElement,
  coarse: DetectedBoxRect,
  opts: { polarity?: PolarityMode; threshold?: number | null } = {}
): DetectedBoxRect {
  const imgW = img.naturalWidth || img.width;
  const imgH = img.naturalHeight || img.height;
  if (imgW <= 0 || imgH <= 0 || coarse.w <= 0 || coarse.h <= 0) return coarse;

  // Slightly expand search window so tightly clipped OCR boxes don't cut off stroke tips.
  const expX = coarse.w * 0.05;
  const expY = coarse.h * 0.05;
  const searchRect: DetectedBoxRect = {
    x: Math.max(0, coarse.x - expX),
    y: Math.max(0, coarse.y - expY),
    w: Math.min(1 - Math.max(0, coarse.x - expX), coarse.w + expX * 2),
    h: Math.min(1 - Math.max(0, coarse.y - expY), coarse.h + expY * 2),
  };

  const mask = buildForegroundMaskForRect(img, searchRect, {
    polarity: opts.polarity,
    threshold: opts.threshold,
    targetDim: 96,
    pruneEdge: false,
  });
  if (!mask) return coarse;

  const { fg, workW, workH, sx, sy, sw, sh } = mask;
  let minX = workW;
  let minY = workH;
  let maxX = -1;
  let maxY = -1;
  let inkCount = 0;
  for (let y = 0; y < workH; y++) {
    const row = y * workW;
    for (let x = 0; x < workW; x++) {
      if (fg[row + x]) {
        inkCount++;
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
  }

  if (inkCount < 6 || maxX <= minX || maxY <= minY) return coarse;
  const bw = maxX - minX + 1;
  const bh = maxY - minY + 1;
  // Guard against degenerate tiny noise speckles collapsing a valid OCR box.
  if (bw < workW * 0.18 || bh < workH * 0.18) return coarse;

  const pad = Math.max(1, Math.round(Math.max(bw, bh) * 0.07));
  const x0 = Math.max(0, minX - pad);
  const y0 = Math.max(0, minY - pad);
  const x1 = Math.min(workW, maxX + 1 + pad);
  const y1 = Math.min(workH, maxY + 1 + pad);

  const absX0 = sx + (x0 / workW) * sw;
  const absY0 = sy + (y0 / workH) * sh;
  const absW = ((x1 - x0) / workW) * sw;
  const absH = ((y1 - y0) / workH) * sh;

  return {
    x: Number(Math.max(0, Math.min(1, absX0 / imgW)).toFixed(4)),
    y: Number(Math.max(0, Math.min(1, absY0 / imgH)).toFixed(4)),
    w: Number(Math.max(0.02, Math.min(1, absW / imgW)).toFixed(4)),
    h: Number(Math.max(0.02, Math.min(1, absH / imgH)).toFixed(4)),
  };
}

function estimateCharAdvanceWeight(ch: string): number {
  const cp = ch.codePointAt(0) ?? 0;
  // CJK / fullwidth characters occupy roughly a full square em.
  if (
    (cp >= 0x4e00 && cp <= 0x9fff) ||
    (cp >= 0x3400 && cp <= 0x4dbf) ||
    (cp >= 0x3040 && cp <= 0x30ff) ||
    (cp >= 0xac00 && cp <= 0xd7af) ||
    (cp >= 0xff00 && cp <= 0xffef)
  ) {
    return 1.0;
  }
  if (/[ilI1|!.,;:'`tjfr]/.test(ch)) return 0.38;
  if (/[WMmw@#%&]/.test(ch)) return 0.92;
  if (/[A-Z]/.test(ch)) return 0.72;
  return 0.6;
}

/**
 * Splits an OCR text-line (or multi-character word) bounding box into individual character
 * boxes using OCR's known character sequence as a strong count & advance-width prior,
 * snapping each cut to the deepest local ink valley.
 */
export function splitLineRegionByCharCount(
  img: HTMLImageElement,
  lineRect: DetectedBoxRect,
  chars: string[],
  opts: { polarity?: PolarityMode; threshold?: number | null } = {}
): Array<DetectedBoxRect & { ch: string }> {
  const n = chars.length;
  if (n === 0 || lineRect.w <= 0 || lineRect.h <= 0) return [];
  if (n === 1) {
    return [{ ...refineCropBoxToInk(img, lineRect, opts), ch: chars[0] }];
  }

  const imgW = img.naturalWidth || img.width;
  const imgH = img.naturalHeight || img.height;
  if (imgW <= 0 || imgH <= 0) return [];

  const isVertical = lineRect.h * imgH > lineRect.w * imgW * 1.65;
  const mask = buildForegroundMaskForRect(img, lineRect, {
    polarity: opts.polarity,
    threshold: opts.threshold,
    targetDim: Math.min(440, Math.max(120, n * 32)),
  });

  const weights = chars.map(estimateCharAdvanceWeight);
  const totalWeight = weights.reduce((a, b) => a + b, 0) || n;

  // Fallback proportional split if foreground mask couldn't be computed cleanly.
  const proportionalFallback = (): Array<DetectedBoxRect & { ch: string }> => {
    const out: Array<DetectedBoxRect & { ch: string }> = [];
    let acc = 0;
    for (let i = 0; i < n; i++) {
      const f0 = acc / totalWeight;
      acc += weights[i];
      const f1 = acc / totalWeight;
      if (isVertical) {
        out.push({
          ch: chars[i],
          x: lineRect.x,
          y: Number((lineRect.y + lineRect.h * f0).toFixed(4)),
          w: lineRect.w,
          h: Number(Math.max(0.02, lineRect.h * (f1 - f0)).toFixed(4)),
        });
      } else {
        out.push({
          ch: chars[i],
          x: Number((lineRect.x + lineRect.w * f0).toFixed(4)),
          y: lineRect.y,
          w: Number(Math.max(0.02, lineRect.w * (f1 - f0)).toFixed(4)),
          h: lineRect.h,
        });
      }
    }
    return out;
  };

  if (!mask) return proportionalFallback();

  const { fg, workW, workH, sx, sy, sw, sh } = mask;
  const primaryLen = isVertical ? workH : workW;
  const secondaryLen = isVertical ? workW : workH;
  const proj = new Uint32Array(primaryLen);
  let totalInk = 0;
  for (let p = 0; p < primaryLen; p++) {
    let cnt = 0;
    for (let q = 0; q < secondaryLen; q++) {
      const idx = isVertical ? p * workW + q : q * workW + p;
      cnt += fg[idx];
    }
    proj[p] = cnt;
    totalInk += cnt;
  }

  if (totalInk < n * 4) return proportionalFallback();

  let inkStart = 0;
  while (inkStart < primaryLen - 1 && proj[inkStart] === 0) inkStart++;
  let inkEnd = primaryLen - 1;
  while (inkEnd > inkStart && proj[inkEnd] === 0) inkEnd--;
  const inkSpan = Math.max(n * 2, inkEnd - inkStart + 1);

  const cuts: number[] = [inkStart];
  let accW = 0;
  for (let i = 0; i < n - 1; i++) {
    accW += weights[i];
    const expected = inkStart + (accW / totalWeight) * inkSpan;
    const avgCharSpan = inkSpan / n;
    const prevCut = cuts[cuts.length - 1];
    const searchLo = Math.max(prevCut + 2, Math.floor(expected - avgCharSpan * 0.34));
    const searchHi = Math.min(inkEnd - 1, Math.ceil(expected + avgCharSpan * 0.34));

    let bestPos = Math.round(Math.max(prevCut + 2, Math.min(inkEnd - 1, expected)));
    let bestCost = Number.POSITIVE_INFINITY;
    for (let pos = searchLo; pos <= searchHi; pos++) {
      // Smooth 3-column ink sum plus gentle spring penalty toward expected advance boundary.
      const localInk =
        (proj[Math.max(0, pos - 1)] + proj[pos] * 2 + proj[Math.min(primaryLen - 1, pos + 1)]) / 4;
      const distPenalty = Math.abs(pos - expected) / Math.max(4, avgCharSpan) * (secondaryLen * 0.08);
      const cost = localInk + distPenalty;
      if (cost < bestCost) {
        bestCost = cost;
        bestPos = pos;
      }
    }
    cuts.push(bestPos);
  }
  cuts.push(inkEnd + 1);

  const results: Array<DetectedBoxRect & { ch: string }> = [];
  for (let i = 0; i < n; i++) {
    const p0 = cuts[i];
    const p1 = Math.max(p0 + 1, cuts[i + 1] - 1);

    // Tighten both axes inside this slice.
    let minP = p1;
    let maxP = p0;
    let minQ = secondaryLen - 1;
    let maxQ = 0;
    let sliceInk = 0;
    for (let p = p0; p <= p1 && p < primaryLen; p++) {
      for (let q = 0; q < secondaryLen; q++) {
        const idx = isVertical ? p * workW + q : q * workW + p;
        if (fg[idx]) {
          sliceInk++;
          if (p < minP) minP = p;
          if (p > maxP) maxP = p;
          if (q < minQ) minQ = q;
          if (q > maxQ) maxQ = q;
        }
      }
    }

    if (sliceInk < 4 || maxP < minP || maxQ < minQ) {
      minP = p0;
      maxP = p1;
      minQ = 0;
      maxQ = secondaryLen - 1;
    }

    const padP = Math.max(1, Math.round((maxP - minP + 1) * 0.07));
    const padQ = Math.max(1, Math.round((maxQ - minQ + 1) * 0.07));
    const fp0 = Math.max(0, minP - padP);
    const fp1 = Math.min(primaryLen, maxP + 1 + padP);
    const fq0 = Math.max(0, minQ - padQ);
    const fq1 = Math.min(secondaryLen, maxQ + 1 + padQ);

    const x0 = isVertical ? fq0 : fp0;
    const x1 = isVertical ? fq1 : fp1;
    const y0 = isVertical ? fp0 : fq0;
    const y1 = isVertical ? fp1 : fq1;

    const absX = sx + (x0 / workW) * sw;
    const absY = sy + (y0 / workH) * sh;
    const absW = ((x1 - x0) / workW) * sw;
    const absH = ((y1 - y0) / workH) * sh;

    results.push({
      ch: chars[i],
      x: Number(Math.max(0, Math.min(1, absX / imgW)).toFixed(4)),
      y: Number(Math.max(0, Math.min(1, absY / imgH)).toFixed(4)),
      w: Number(Math.max(0.02, Math.min(1, absW / imgW)).toFixed(4)),
      h: Number(Math.max(0.02, Math.min(1, absH / imgH)).toFixed(4)),
    });
  }

  return results;
}
