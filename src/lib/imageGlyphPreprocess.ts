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

interface AlphaBackdrop {
  r: number;
  g: number;
  b: number;
  css: string;
  hasTransparency: boolean;
}

/**
 * Inspects raw RGBA pixels drawn onto a transparent canvas and chooses a high-contrast
 * compositing backdrop when transparency is present (e.g. dark `#14161a` for white/light
 * transparent PNG logos, `#ffffff` for dark text on transparent PNGs).
 */
function detectAlphaBackdrop(rgba: Uint8ClampedArray): AlphaBackdrop {
  const totalPx = rgba.length >> 2;
  if (totalPx <= 0) {
    return { r: 255, g: 255, b: 255, css: "#ffffff", hasTransparency: false };
  }
  const step = Math.max(1, Math.floor(totalPx / 4096));
  let sampled = 0;
  let transparentCount = 0;
  let opaqueCount = 0;
  let opaqueLumaSum = 0;

  for (let i = 0; i < totalPx; i += step) {
    const p = i * 4;
    const a = rgba[p + 3];
    sampled++;
    if (a < 32) {
      transparentCount++;
    } else if (a >= 128) {
      opaqueCount++;
      opaqueLumaSum += 0.299 * rgba[p] + 0.587 * rgba[p + 1] + 0.114 * rgba[p + 2];
    }
  }

  const hasTransparency = sampled > 0 && transparentCount >= sampled * 0.03;
  if (hasTransparency && opaqueCount > 0 && opaqueLumaSum / opaqueCount >= 165) {
    return { r: 20, g: 22, b: 26, css: "#14161a", hasTransparency: true };
  }
  return { r: 255, g: 255, b: 255, css: "#ffffff", hasTransparency };
}

function flattenRgbaWithBackdrop(
  rgba: Uint8ClampedArray,
  rgbFlat: Uint8ClampedArray,
  luma: Float32Array,
  backdrop: AlphaBackdrop
): void {
  const total = luma.length;
  const br = backdrop.r;
  const bg = backdrop.g;
  const bb = backdrop.b;
  for (let i = 0; i < total; i++) {
    const p = i * 4;
    const alpha = rgba[p + 3] / 255;
    const inv = 1 - alpha;
    const r = rgba[p] * alpha + br * inv;
    const g = rgba[p + 1] * alpha + bg * inv;
    const b = rgba[p + 2] * alpha + bb * inv;
    rgbFlat[p] = r;
    rgbFlat[p + 1] = g;
    rgbFlat[p + 2] = b;
    rgbFlat[p + 3] = 255;
    luma[i] = 0.299 * r + 0.587 * g + 0.114 * b;
  }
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

  const extractFlatPixels = (overrideBackdrop?: AlphaBackdrop): AlphaBackdrop => {
    const rgba = wctx.getImageData(0, 0, workW, workH).data;
    const backdrop = overrideBackdrop ?? detectAlphaBackdrop(rgba);
    flattenRgbaWithBackdrop(rgba, rgbFlat, luma, backdrop);
    return backdrop;
  };

  // Draw unrotated onto transparent canvas first so we detect white-on-transparent PNGs
  // accurately and sample true border background before any rotation.
  wctx.clearRect(0, 0, workW, workH);
  wctx.drawImage(img, sx, sy, sw, sh, 0, 0, workW, workH);
  const alphaBackdrop = extractFlatPixels();
  let border = detectBorderStats(rgbFlat, luma, workW, workH);

  // Re-composite onto the detected opaque backdrop so `rawCropDataUrl` never shows transparent white-on-white.
  if (alphaBackdrop.hasTransparency || Math.abs(opts.rotationDeg) > 0.05) {
    wctx.fillStyle = alphaBackdrop.hasTransparency
      ? alphaBackdrop.css
      : `rgb(${Math.round(border.bgR)}, ${Math.round(border.bgG)}, ${Math.round(border.bgB)})`;
    wctx.fillRect(0, 0, workW, workH);
    if (Math.abs(opts.rotationDeg) > 0.05) {
      wctx.save();
      wctx.translate(workW / 2, workH / 2);
      wctx.rotate((opts.rotationDeg * Math.PI) / 180);
      wctx.drawImage(img, sx, sy, sw, sh, -workW / 2, -workH / 2, workW, workH);
      wctx.restore();
      extractFlatPixels(alphaBackdrop);
      border = detectBorderStats(rgbFlat, luma, workW, workH);
    } else {
      wctx.drawImage(img, sx, sy, sw, sh, 0, 0, workW, workH);
    }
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

  const readPixels = (overrideBackdrop?: AlphaBackdrop): AlphaBackdrop => {
    const rgba = ctx.getImageData(0, 0, workW, workH).data;
    const backdrop = overrideBackdrop ?? detectAlphaBackdrop(rgba);
    flattenRgbaWithBackdrop(rgba, rgbFlat, luma, backdrop);
    return backdrop;
  };

  ctx.clearRect(0, 0, workW, workH);
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(img, 0, 0, workW, workH);
  const alphaBackdrop = readPixels();

  let border = detectBorderStats(rgbFlat, luma, workW, workH);
  const rotDeg = opts.rotationDeg ?? 0;
  if (Math.abs(rotDeg) > 0.05) {
    ctx.fillStyle = alphaBackdrop.hasTransparency
      ? alphaBackdrop.css
      : `rgb(${Math.round(border.bgR)}, ${Math.round(border.bgG)}, ${Math.round(border.bgB)})`;
    ctx.fillRect(0, 0, workW, workH);
    ctx.save();
    ctx.translate(workW / 2, workH / 2);
    ctx.rotate((rotDeg * Math.PI) / 180);
    ctx.drawImage(img, -workW / 2, -workH / 2, workW, workH);
    ctx.restore();
    readPixels(alphaBackdrop);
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

    // Pass A: Any X-overlapping pair (including non-adjacent inner strokes under a wide top stroke
    // like 宀/厂/广/疒) whose merged width stays within a single character width, choosing highest overlap ratio.
    let bestOverlapI = -1;
    let bestOverlapJ = -1;
    let bestOverlapRatio = -1;
    for (let i = 0; i < boxes.length - 1; i++) {
      const a = boxes[i];
      for (let j = i + 1; j < boxes.length; j++) {
        const b = boxes[j];
        if (b.minX > a.maxX + 1) break;
        const mergedW = Math.max(a.maxX, b.maxX) - Math.min(a.minX, b.minX) + 1;
        if (mergedW > lineH * 1.32) continue;
        const overlap = Math.min(a.maxX, b.maxX) - Math.max(a.minX, b.minX) + 1;
        const minW = Math.max(1, Math.min(boxWidth(a), boxWidth(b)));
        const ratio = overlap / minW;
        if (ratio > bestOverlapRatio) {
          bestOverlapRatio = ratio;
          bestOverlapI = i;
          bestOverlapJ = j;
        }
      }
    }
    if (bestOverlapI >= 0 && bestOverlapJ >= 0) {
      boxes[bestOverlapI] = mergePixelBox(boxes[bestOverlapI], boxes[bestOverlapJ]);
      boxes.splice(bestOverlapJ, 1);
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

  ctx.clearRect(0, 0, w, h);
  ctx.drawImage(img, 0, 0, w, h);
  const rgba = ctx.getImageData(0, 0, w, h).data;
  const backdrop = detectAlphaBackdrop(rgba);
  const total = w * h;
  const rgbFlat = new Uint8ClampedArray(total * 4);
  const luma = new Float32Array(total);
  flattenRgbaWithBackdrop(rgba, rgbFlat, luma, backdrop);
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
  opts: {
    polarity?: PolarityMode;
    threshold?: number | null;
    targetDim?: number;
    minShortDim?: number;
    maxWorkDim?: number;
    pruneEdge?: boolean;
  }
): {
  fg: Uint8Array;
  fgTotal: number;
  workW: number;
  workH: number;
  sx: number;
  sy: number;
  sw: number;
  sh: number;
} | null {
  const imgW = img.naturalWidth || img.width;
  const imgH = img.naturalHeight || img.height;
  if (imgW <= 0 || imgH <= 0) return null;

  const sx = Math.max(0, Math.min(imgW - 1, rect.x * imgW));
  const sy = Math.max(0, Math.min(imgH - 1, rect.y * imgH));
  const sw = Math.max(4, Math.min(imgW - sx, rect.w * imgW));
  const sh = Math.max(4, Math.min(imgH - sy, rect.h * imgH));

  const targetDim = opts.targetDim ?? 96;
  const maxWorkDim = opts.maxWorkDim ?? 480;
  let scale = Math.max(0.5, Math.min(3, targetDim / Math.max(sw, sh)));
  if (opts.minShortDim && Math.min(sw, sh) * scale < opts.minShortDim) {
    scale = Math.min(3, opts.minShortDim / Math.max(1, Math.min(sw, sh)));
  }
  if (Math.max(sw, sh) * scale > maxWorkDim) {
    scale = maxWorkDim / Math.max(1, Math.max(sw, sh));
  }
  const workW = Math.max(16, Math.min(maxWorkDim, Math.round(sw * scale)));
  const workH = Math.max(16, Math.min(maxWorkDim, Math.round(sh * scale)));

  const canvas = document.createElement("canvas");
  canvas.width = workW;
  canvas.height = workH;
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  if (!ctx) return null;

  ctx.clearRect(0, 0, workW, workH);
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(img, sx, sy, sw, sh, 0, 0, workW, workH);
  const rgba = ctx.getImageData(0, 0, workW, workH).data;
  const backdrop = detectAlphaBackdrop(rgba);
  const total = workW * workH;
  const rgbFlat = new Uint8ClampedArray(total * 4);
  const luma = new Float32Array(total);
  flattenRgbaWithBackdrop(rgba, rgbFlat, luma, backdrop);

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
  const invW = 1 / Math.max(1, workW - 1);
  const invH = 1 / Math.max(1, workH - 1);
  if (polarity === "auto") {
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
          bgR =
            0.5 *
            (border.top.r * (1 - fy) +
              border.bottom.r * fy +
              border.left.r * (1 - fx) +
              border.right.r * fx);
          bgG =
            0.5 *
            (border.top.g * (1 - fy) +
              border.bottom.g * fy +
              border.left.g * (1 - fx) +
              border.right.g * fx);
          bgB =
            0.5 *
            (border.top.b * (1 - fy) +
              border.bottom.b * fy +
              border.left.b * (1 - fx) +
              border.right.b * fx);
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
    opts.threshold !== null && opts.threshold !== undefined
      ? Math.max(16, Math.min(240, Math.round(opts.threshold)))
      : computeOtsuThreshold(hist, total);

  const inkMap = new Uint8Array(total);
  const fg = new Uint8Array(total);
  let fgTotal = 0;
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
      fgTotal++;
    }
  }
  if (opts.pruneEdge) {
    pruneEdgeIntrusionNoise(inkMap, workW, workH);
    fgTotal = 0;
    for (let i = 0; i < total; i++) {
      const bit = inkMap[i] >= 128 ? 1 : 0;
      fg[i] = bit;
      fgTotal += bit;
    }
  }

  return { fg, fgTotal, workW, workH, sx, sy, sw, sh };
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

  if (inkCount < 6 || inkCount > workW * workH * 0.85 || maxX <= minX || maxY <= minY) {
    return coarse;
  }
  const bw = maxX - minX + 1;
  const bh = maxY - minY + 1;
  // Guard against degenerate tiny noise speckles collapsing a valid OCR box.
  if (bw < workW * 0.22 || bh < workH * 0.25) return coarse;

  const pad = Math.max(1, Math.round(Math.max(bw, bh) * 0.08));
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
    w: Number(Math.max(0.008, Math.min(1, absW / imgW)).toFixed(4)),
    h: Number(Math.max(0.008, Math.min(1, absH / imgH)).toFixed(4)),
  };
}

export function estimateCharAdvanceWeight(ch: string): number {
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
  if (/\s/.test(ch)) return 0.42;
  if (/[ilI1|!.,;:'`tjfr]/.test(ch)) return 0.38;
  if (/[WMmw@#%&]/.test(ch)) return 0.92;
  if (/[A-Z]/.test(ch)) return 0.72;
  return 0.6;
}

export interface OcrCharPrior {
  ch: string;
  /** Optional coarse per-character box from OCR (e.g. WeChatOCR CTC block, normalized 0..1). */
  box?: DetectedBoxRect;
  confidence?: number;
}

interface AxisCluster {
  minP: number;
  maxP: number;
  minQ: number;
  maxQ: number;
  area: number;
}

function isCjkChar(ch: string): boolean {
  const cp = ch.codePointAt(0) ?? 0;
  return (
    (cp >= 0x4e00 && cp <= 0x9fff) ||
    (cp >= 0x3400 && cp <= 0x4dbf) ||
    (cp >= 0x3040 && cp <= 0x30ff) ||
    (cp >= 0xac00 && cp <= 0xd7af)
  );
}

function padNormalizedBox(b: DetectedBoxRect, padFrac = 0.08): DetectedBoxRect {
  const padX = b.w * padFrac;
  const padY = b.h * padFrac;
  const x0 = Math.max(0, b.x - padX);
  const y0 = Math.max(0, b.y - padY);
  const x1 = Math.min(1, b.x + b.w + padX);
  const y1 = Math.min(1, b.y + b.h + padY);
  return {
    x: Number(x0.toFixed(4)),
    y: Number(y0.toFixed(4)),
    w: Number(Math.max(0.008, x1 - x0).toFixed(4)),
    h: Number(Math.max(0.008, y1 - y0).toFixed(4)),
  };
}

/**
 * OCR-guided exact character box alignment inside a detected text line (`lineBox`).
 *
 * Designed specifically for neural OCR engines such as WeChatOCR / Apple Vision / HTTP wxocr:
 * - Uses `lineBox` (DBNet) as a clean ROI so background icons/photos/other lines never interfere.
 * - Extracts connected ink components inside the padded line ROI, discards out-of-line padding
 *   debris and thin underline bars, and merges vertically stacked strokes (e.g. 禾+日 = 香).
 * - Splits touching clusters that span multiple OCR priors at their deepest ink valley.
 * - Solves exact 1D Dynamic Programming to partition `M` ink clusters into `N` characters using
 *   OCR character centers, advance weights, and intra-char vs inter-char gap costs — eliminating
 *   CTC horizontal drift (~5–15%) AND preventing CJK radical splitting (湖/川/明/行).
 * - Applies a two-level noise/photo-texture sanity guard: whenever the foreground mask degrades
 *   (e.g. complex photo texture or two-tone background split), safely falls back to gently padded
 *   WeChatOCR per-character boxes instead of clipping or collapsing glyphs.
 */
export function alignOcrLineToExactCharBoxes(
  img: HTMLImageElement,
  lineBox: DetectedBoxRect,
  charPriors: OcrCharPrior[],
  opts: { polarity?: PolarityMode; threshold?: number | null } = {}
): Array<DetectedBoxRect & { ch: string; confidence: number }> {
  const n = charPriors.length;
  if (n === 0) return [];

  const imgW = img.naturalWidth || img.width;
  const imgH = img.naturalHeight || img.height;
  if (imgW <= 0 || imgH <= 0) return [];

  // Compute union of lineBox and all valid char prior boxes so edge strokes aren't excluded.
  let uMinX = lineBox.w > 0 ? lineBox.x : 1;
  let uMinY = lineBox.h > 0 ? lineBox.y : 1;
  let uMaxX = lineBox.w > 0 ? lineBox.x + lineBox.w : 0;
  let uMaxY = lineBox.h > 0 ? lineBox.y + lineBox.h : 0;
  let validPriorBoxes = 0;
  for (const p of charPriors) {
    if (p.box && p.box.w > 0.002 && p.box.h > 0.002) {
      validPriorBoxes++;
      uMinX = Math.min(uMinX, p.box.x);
      uMinY = Math.min(uMinY, p.box.y);
      uMaxX = Math.max(uMaxX, p.box.x + p.box.w);
      uMaxY = Math.max(uMaxY, p.box.y + p.box.h);
    }
  }
  if (uMaxX <= uMinX || uMaxY <= uMinY) return [];

  const effectiveLine: DetectedBoxRect = {
    x: Math.max(0, uMinX),
    y: Math.max(0, uMinY),
    w: Math.min(1, uMaxX) - Math.max(0, uMinX),
    h: Math.min(1, uMaxY) - Math.max(0, uMinY),
  };

  // Detect horizontal vs vertical reading orientation from prior centers (preferred) or aspect ratio.
  let isVertical = effectiveLine.h * imgH > effectiveLine.w * imgW * 1.65;
  if (validPriorBoxes >= 2) {
    let cxMin = Number.POSITIVE_INFINITY;
    let cxMax = Number.NEGATIVE_INFINITY;
    let cyMin = Number.POSITIVE_INFINITY;
    let cyMax = Number.NEGATIVE_INFINITY;
    for (const p of charPriors) {
      if (!p.box) continue;
      const cx = (p.box.x + p.box.w * 0.5) * imgW;
      const cy = (p.box.y + p.box.h * 0.5) * imgH;
      if (cx < cxMin) cxMin = cx;
      if (cx > cxMax) cxMax = cx;
      if (cy < cyMin) cyMin = cy;
      if (cy > cyMax) cyMax = cy;
    }
    if (Number.isFinite(cxMin) && Number.isFinite(cyMin)) {
      isVertical = cyMax - cyMin > (cxMax - cxMin) * 1.35;
    }
  }

  const weights = charPriors.map((p) => estimateCharAdvanceWeight(p.ch));
  const totalWeight = weights.reduce((a, b) => a + b, 0) || n;

  // Clean fallback when foreground segmentation fails on noisy photo backgrounds:
  // gently pad OCR's neural per-char boxes (+8% margin so CTC drift never clips strokes),
  // or proportionally split the line box when only line-level boxes are provided.
  const buildFallbackBoxes = (): Array<DetectedBoxRect & { ch: string; confidence: number }> => {
    const out: Array<DetectedBoxRect & { ch: string; confidence: number }> = [];
    let acc = 0;
    for (let k = 0; k < n; k++) {
      const prior = charPriors[k];
      const f0 = acc / totalWeight;
      acc += weights[k];
      const f1 = acc / totalWeight;
      if (prior.box && prior.box.w > 0.002 && prior.box.h > 0.002) {
        const padded = padNormalizedBox(prior.box, 0.08);
        out.push({ ...padded, ch: prior.ch, confidence: prior.confidence ?? 0.9 });
      } else if (isVertical) {
        out.push({
          ch: prior.ch,
          x: Number(effectiveLine.x.toFixed(4)),
          y: Number((effectiveLine.y + effectiveLine.h * f0).toFixed(4)),
          w: Number(Math.max(0.008, effectiveLine.w).toFixed(4)),
          h: Number(Math.max(0.008, effectiveLine.h * (f1 - f0)).toFixed(4)),
          confidence: prior.confidence ?? 0.9,
        });
      } else {
        out.push({
          ch: prior.ch,
          x: Number((effectiveLine.x + effectiveLine.w * f0).toFixed(4)),
          y: Number(effectiveLine.y.toFixed(4)),
          w: Number(Math.max(0.008, effectiveLine.w * (f1 - f0)).toFixed(4)),
          h: Number(Math.max(0.008, effectiveLine.h).toFixed(4)),
          confidence: prior.confidence ?? 0.9,
        });
      }
    }
    return out;
  };

  const lineShortPx = isVertical ? effectiveLine.w * imgW : effectiveLine.h * imgH;
  const padPrimaryPx = Math.max(4, lineShortPx * 0.18);
  const padSecondaryPx = Math.max(4, lineShortPx * 0.16);
  const padXNorm = (isVertical ? padSecondaryPx : padPrimaryPx) / imgW;
  const padYNorm = (isVertical ? padPrimaryPx : padSecondaryPx) / imgH;

  const roiX0 = Math.max(0, effectiveLine.x - padXNorm);
  const roiY0 = Math.max(0, effectiveLine.y - padYNorm);
  const roiX1 = Math.min(1, effectiveLine.x + effectiveLine.w + padXNorm);
  const roiY1 = Math.min(1, effectiveLine.y + effectiveLine.h + padYNorm);
  const roiRect: DetectedBoxRect = {
    x: roiX0,
    y: roiY0,
    w: Math.max(0.004, roiX1 - roiX0),
    h: Math.max(0.004, roiY1 - roiY0),
  };

  const mask = buildForegroundMaskForRect(img, roiRect, {
    polarity: opts.polarity,
    threshold: opts.threshold,
    targetDim: Math.min(560, Math.max(140, n * 38)),
    minShortDim: 40,
    maxWorkDim: 560,
    pruneEdge: false,
  });
  if (!mask) return buildFallbackBoxes();

  const { fg, fgTotal, workW, workH, sx, sy, sw, sh } = mask;
  const totalPx = workW * workH;
  const fgRatio = fgTotal / Math.max(1, totalPx);
  if (fgTotal < Math.max(6, n * 4) || fgRatio < 0.01 || fgRatio > 0.78) {
    return buildFallbackBoxes();
  }

  const primaryLen = isVertical ? workH : workW;
  const secondaryLen = isVertical ? workW : workH;

  const normXToWork = (nx: number) => ((nx * imgW - sx) / Math.max(1e-5, sw)) * workW;
  const normYToWork = (ny: number) => ((ny * imgH - sy) / Math.max(1e-5, sh)) * workH;
  const innerP0 = isVertical ? normYToWork(effectiveLine.y) : normXToWork(effectiveLine.x);
  const innerP1 = isVertical
    ? normYToWork(effectiveLine.y + effectiveLine.h)
    : normXToWork(effectiveLine.x + effectiveLine.w);
  const innerQ0 = isVertical ? normXToWork(effectiveLine.x) : normYToWork(effectiveLine.y);
  const innerQ1 = isVertical
    ? normXToWork(effectiveLine.x + effectiveLine.w)
    : normYToWork(effectiveLine.y + effectiveLine.h);
  const lineShortWork = Math.max(8, innerQ1 - innerQ0);
  const innerPSpan = Math.max(8, innerP1 - innerP0);

  const compMinArea = Math.max(2, Math.round(lineShortWork * lineShortWork * 0.0035));
  const rawComps = extractConnectedComponents(fg, workW, 0, 0, workW - 1, workH - 1, compMinArea);
  if (rawComps.length === 0) return buildFallbackBoxes();

  // Convert components to reading-axis (P = primary, Q = secondary) and prune out-of-line padding debris.
  const marginTolP = lineShortWork * 0.08;
  const marginTolQ = lineShortWork * 0.1;
  let clusters: AxisCluster[] = [];
  for (const c of rawComps) {
    const minP = isVertical ? c.minY : c.minX;
    const maxP = isVertical ? c.maxY : c.maxX;
    const minQ = isVertical ? c.minX : c.minY;
    const maxQ = isVertical ? c.maxX : c.maxY;
    const spanP = maxP - minP + 1;
    const spanQ = maxQ - minQ + 1;

    // Giant background leak spanning virtually the whole ROI -> noisy photo, fall back safely.
    if (
      n >= 2 &&
      spanP >= innerPSpan * 0.9 &&
      spanQ >= secondaryLen * 0.9 &&
      c.area >= totalPx * 0.42
    ) {
      return buildFallbackBoxes();
    }

    // Discard components completely outside the OCR line's core bounds (adjacent lines/icons in padding).
    if (maxP < innerP0 - marginTolP || minP > innerP1 + marginTolP) continue;
    if (maxQ < innerQ0 - marginTolQ || minQ > innerQ1 + marginTolQ) continue;

    clusters.push({ minP, maxP, minQ, maxQ, area: c.area });
  }
  if (clusters.length === 0) return buildFallbackBoxes();

  // Filter out long thin underline / strikethrough / border divider bars if real taller glyph components exist.
  const nonBarClusters = clusters.filter(
    (c) => !(c.maxP - c.minP + 1 > lineShortWork * 1.55 && c.maxQ - c.minQ + 1 < lineShortWork * 0.22)
  );
  if (nonBarClusters.length > 0) {
    clusters = nonBarClusters;
  }

  // Noise explosion guard (speckled texture where every grain formed a tiny component).
  if (clusters.length > Math.max(96, n * 6)) {
    return buildFallbackBoxes();
  }

  // Build work-space prior intervals [priorP0, priorP1] & centers for all N characters.
  const hasExplicitPriors = validPriorBoxes >= Math.ceil(n * 0.6);
  let inkMinP = primaryLen - 1;
  let inkMaxP = 0;
  for (const c of clusters) {
    if (c.minP < inkMinP) inkMinP = c.minP;
    if (c.maxP > inkMaxP) inkMaxP = c.maxP;
  }
  const actualInkSpan = Math.max(n * 3, inkMaxP - inkMinP + 1);

  const priorP0 = new Float64Array(n);
  const priorP1 = new Float64Array(n);
  const priorCenter = new Float64Array(n);
  const priorSpan = new Float64Array(n);
  const expectedSpan = new Float64Array(n);
  let accW = 0;
  for (let k = 0; k < n; k++) {
    const f0 = accW / totalWeight;
    accW += weights[k];
    const f1 = accW / totalWeight;
    const propP0 = inkMinP + f0 * actualInkSpan;
    const propP1 = inkMinP + f1 * actualInkSpan;
    const pb = charPriors[k].box;
    if (pb && pb.w > 0.002 && pb.h > 0.002) {
      const p0 = isVertical ? normYToWork(pb.y) : normXToWork(pb.x);
      const p1 = isVertical ? normYToWork(pb.y + pb.h) : normXToWork(pb.x + pb.w);
      priorP0[k] = p0;
      priorP1[k] = Math.max(p0 + 2, p1);
    } else {
      priorP0[k] = propP0;
      priorP1[k] = Math.max(propP0 + 2, propP1);
    }
    priorSpan[k] = Math.max(2, priorP1[k] - priorP0[k]);
    priorCenter[k] = 0.5 * (priorP0[k] + priorP1[k]);
    const weightSpan = (weights[k] / totalWeight) * actualInkSpan;
    expectedSpan[k] = isCjkChar(charPriors[k].ch)
      ? Math.max(lineShortWork * 0.62, Math.min(lineShortWork * 1.2, weightSpan))
      : Math.max(3, weightSpan);
  }

  // Gently compensate for small uniform line-wide CTC horizontal shift so priors center on ink.
  if (hasExplicitPriors && n >= 2) {
    const priorMid = 0.5 * (priorP0[0] + priorP1[n - 1]);
    const inkMid = 0.5 * (inkMinP + inkMaxP);
    const shift = inkMid - priorMid;
    if (Math.abs(shift) > 0.5 && Math.abs(shift) <= lineShortWork * 0.4) {
      for (let k = 0; k < n; k++) {
        priorP0[k] += shift;
        priorP1[k] += shift;
        priorCenter[k] += shift;
      }
    }
  }

  let maxPriorSpan = lineShortWork;
  for (let k = 0; k < n; k++) {
    if (priorSpan[k] > maxPriorSpan) maxPriorSpan = priorSpan[k];
  }

  // Step 1: Merge vertically/secondary-axis stacked strokes (strong primary-axis overlap, e.g. 禾+日=香, 宀+子=字, i+dot).
  const maxVertMergeSpan = Math.max(lineShortWork * 1.3, maxPriorSpan * 1.25);
  let mergedVert = true;
  while (mergedVert && clusters.length > 1) {
    mergedVert = false;
    clusters.sort((a, b) => a.minP - b.minP);
    let bestI = -1;
    let bestJ = -1;
    let bestRatio = 0.34;
    for (let i = 0; i < clusters.length - 1; i++) {
      const a = clusters[i];
      for (let j = i + 1; j < clusters.length; j++) {
        const b = clusters[j];
        if (b.minP > a.maxP) break;
        const mergedSpanP = Math.max(a.maxP, b.maxP) - Math.min(a.minP, b.minP) + 1;
        if (mergedSpanP > maxVertMergeSpan) continue;
        const overlapP = Math.min(a.maxP, b.maxP) - Math.max(a.minP, b.minP) + 1;
        const minSpanP = Math.max(1, Math.min(a.maxP - a.minP + 1, b.maxP - b.minP + 1));
        const ratio = overlapP / minSpanP;
        if (ratio > bestRatio) {
          bestRatio = ratio;
          bestI = i;
          bestJ = j;
        }
      }
    }
    if (bestI >= 0 && bestJ >= 0) {
      const a = clusters[bestI];
      const b = clusters[bestJ];
      clusters[bestI] = {
        minP: Math.min(a.minP, b.minP),
        maxP: Math.max(a.maxP, b.maxP),
        minQ: Math.min(a.minQ, b.minQ),
        maxQ: Math.max(a.maxQ, b.maxQ),
        area: a.area + b.area,
      };
      clusters.splice(bestJ, 1);
      mergedVert = true;
    }
  }
  clusters.sort((a, b) => a.minP + a.maxP - (b.minP + b.maxP));

  // Helper: tighten a [p0..p1] slice inside cluster's secondary bounds onto exact ink pixels.
  const tightenSlice = (p0: number, p1: number, qLo: number, qHi: number): AxisCluster => {
    const startP = Math.max(0, Math.min(primaryLen - 1, Math.floor(p0)));
    const endP = Math.max(startP, Math.min(primaryLen - 1, Math.ceil(p1)));
    const startQ = Math.max(0, Math.min(secondaryLen - 1, Math.floor(qLo)));
    const endQ = Math.max(startQ, Math.min(secondaryLen - 1, Math.ceil(qHi)));
    let minP = endP;
    let maxP = startP;
    let minQ = endQ;
    let maxQ = startQ;
    let area = 0;
    for (let p = startP; p <= endP; p++) {
      for (let q = startQ; q <= endQ; q++) {
        const idx = isVertical ? p * workW + q : q * workW + p;
        if (fg[idx]) {
          area++;
          if (p < minP) minP = p;
          if (p > maxP) maxP = p;
          if (q < minQ) minQ = q;
          if (q > maxQ) maxQ = q;
        }
      }
    }
    if (area < 2 || maxP < minP || maxQ < minQ) {
      return { minP: startP, maxP: endP, minQ: startQ, maxQ: endQ, area: Math.max(1, area) };
    }
    return { minP, maxP, minQ, maxQ, area };
  };

  // Helper: find deepest ink valley inside [searchLo..searchHi] for a cluster.
  const findValleyCut = (
    c: AxisCluster,
    expectedPos: number,
    searchLo: number,
    searchHi: number,
    stepRef: number
  ): number => {
    const lo = Math.max(c.minP + 2, Math.floor(searchLo));
    const hi = Math.min(c.maxP - 2, Math.ceil(searchHi));
    if (lo > hi) return Math.round(Math.max(c.minP + 1, Math.min(c.maxP - 1, expectedPos)));
    const spanQ = Math.max(1, c.maxQ - c.minQ + 1);
    const colInk = (p: number): number => {
      const cp = Math.max(c.minP, Math.min(c.maxP, p));
      let cnt = 0;
      for (let q = c.minQ; q <= c.maxQ; q++) {
        const idx = isVertical ? cp * workW + q : q * workW + cp;
        cnt += fg[idx];
      }
      return cnt;
    };
    let bestPos = Math.round(Math.max(lo, Math.min(hi, expectedPos)));
    let bestCost = Number.POSITIVE_INFINITY;
    for (let pos = lo; pos <= hi; pos++) {
      const smooth = (colInk(pos - 1) + colInk(pos) * 2 + colInk(pos + 1)) * 0.25;
      const distPenalty = (Math.abs(pos - expectedPos) / Math.max(4, stepRef)) * (spanQ * 0.14);
      const cost = smooth + distPenalty;
      if (cost < bestCost) {
        bestCost = cost;
        bestPos = pos;
      }
    }
    return bestPos;
  };

  // Step 2: Pre-split touching/connected clusters that clearly span >= 2 OCR priors
  // (handles both pure M < N cursive/tight kerning AND mixed split-radical + touching-pair lines).
  if (n >= 2) {
    const splitClusters: AxisCluster[] = [];
    for (const c of clusters) {
      const cSpan = c.maxP - c.minP + 1;
      let owned: number[] = [];
      if (clusters.length === 1) {
        for (let k = 0; k < n; k++) owned.push(k);
      } else {
        for (let k = 0; k < n; k++) {
          const tol = priorSpan[k] * 0.12;
          if (priorCenter[k] >= c.minP - tol && priorCenter[k] <= c.maxP + tol) {
            owned.push(k);
          }
        }
      }
      const ownedExpectedSum = owned.reduce((acc, k) => acc + expectedSpan[k], 0);
      const shouldSplit =
        owned.length >= 2 &&
        cSpan >= Math.max(8, ownedExpectedSum * 0.62) &&
        (clusters.length < n || cSpan >= lineShortWork * 1.32);

      if (!shouldSplit) {
        splitClusters.push(c);
        continue;
      }

      const cuts: number[] = [c.minP];
      const firstIdx = owned[0];
      const lastIdx = owned[owned.length - 1];
      const ownedWeightSum = owned.reduce((acc, k) => acc + weights[k], 0) || owned.length;
      const priorSpanStart = priorP0[firstIdx];
      const priorSpanLen = Math.max(1, priorP1[lastIdx] - priorSpanStart);
      let accOwnedW = 0;

      for (let r = 0; r < owned.length - 1; r++) {
        const kA = owned[r];
        const kB = owned[r + 1];
        accOwnedW += weights[kA];
        const rawBoundary =
          hasExplicitPriors && priorP1[kA] <= priorP0[kB] + priorSpan[kA] * 0.35
            ? 0.5 * (priorP1[kA] + priorP0[kB])
            : 0.5 * (priorCenter[kA] + priorCenter[kB]);
        // Rescale boundary gently into [c.minP, c.maxP] so drifted edge priors stay inside the cluster.
        const frac = hasExplicitPriors
          ? Math.max(0.08, Math.min(0.92, (rawBoundary - priorSpanStart) / priorSpanLen))
          : accOwnedW / ownedWeightSum;
        const expectedCut = c.minP + frac * cSpan;
        const stepRef = cSpan / owned.length;
        const prevCut = cuts[cuts.length - 1];
        const lo = Math.max(prevCut + 2, expectedCut - stepRef * 0.32);
        const hi = Math.min(c.maxP - 2, expectedCut + stepRef * 0.32);
        const cutPos = findValleyCut(c, expectedCut, lo, hi, stepRef);
        cuts.push(Math.max(prevCut + 2, Math.min(c.maxP - 1, cutPos)));
      }
      cuts.push(c.maxP + 1);

      for (let r = 0; r < cuts.length - 1; r++) {
        const sub = tightenSlice(cuts[r], cuts[r + 1] - 1, c.minQ, c.maxQ);
        splitClusters.push(sub);
      }
    }
    clusters = splitClusters;
    clusters.sort((a, b) => a.minP + a.maxP - (b.minP + b.maxP));

    // If still M < N (e.g. tight touching glyphs where a prior fell outside), split widest cluster at its deepest valley.
    const avgExpected = actualInkSpan / n;
    let splitGuard = 0;
    while (clusters.length < n && splitGuard < n * 2) {
      splitGuard++;
      let widestIdx = -1;
      let widestSpan = 5;
      for (let i = 0; i < clusters.length; i++) {
        const sp = clusters[i].maxP - clusters[i].minP + 1;
        if (sp > widestSpan) {
          widestSpan = sp;
          widestIdx = i;
        }
      }
      if (widestIdx < 0) break;
      const target = clusters[widestIdx];
      const mid = 0.5 * (target.minP + target.maxP);
      const cut = findValleyCut(
        target,
        mid,
        target.minP + widestSpan * 0.28,
        target.maxP - widestSpan * 0.28,
        Math.max(4, avgExpected)
      );
      const leftSub = tightenSlice(target.minP, cut - 1, target.minQ, target.maxQ);
      const rightSub = tightenSlice(cut, target.maxP, target.minQ, target.maxQ);
      clusters.splice(widestIdx, 1, leftSub, rightSub);
    }
  }

  const m = clusters.length;
  if (m < n) {
    return buildFallbackBoxes();
  }

  // Step 3: Exact 1D Dynamic Programming partitioning `m` ordered clusters into `n` contiguous characters.
  // When m === n, this directly pairs 1-to-1 (eliminating 100% of CTC drift); when m > n, it groups
  // multi-radical CJK characters (湖 = 氵+古+月, 川 = 丿+丨+丨, 明 = 日+月) globally optimally!
  const normUnit = Math.max(6, lineShortWork);
  const INF = 1e12;
  const maxGroupSize = n === 1 ? m : Math.min(m - n + 1, 10);

  // Precompute prefix cluster bounds and adjacent gaps for O(1) range queries.
  const adjGap = new Float64Array(Math.max(0, m - 1));
  for (let i = 0; i < m - 1; i++) {
    adjGap[i] = Math.max(0, clusters[i + 1].minP - clusters[i].maxP - 1);
  }

  const dp: Float64Array[] = Array.from({ length: n + 1 }, () => new Float64Array(m + 1).fill(INF));
  const parent: Int32Array[] = Array.from({ length: n + 1 }, () => new Int32Array(m + 1).fill(-1));
  dp[0][0] = 0;

  for (let k = 1; k <= n; k++) {
    const ch = charPriors[k - 1].ch;
    const isCjk = isCjkChar(ch);
    const pCen = priorCenter[k - 1];
    const p0 = priorP0[k - 1];
    const p1 = priorP1[k - 1];
    const pSp = priorSpan[k - 1];
    const expSp = expectedSpan[k - 1];
    const maxAllowedSp = isCjk
      ? Math.max(expSp * 1.42, lineShortWork * 1.34)
      : Math.max(expSp * 1.65, pSp * 1.55);
    const minExpectedSp = isCjk ? expSp * 0.36 : expSp * 0.25;

    const endLo = k;
    const endHi = m - (n - k);
    for (let end = endLo; end <= endHi; end++) {
      const startLo = Math.max(k - 1, end - maxGroupSize);
      let gMinP = Number.POSITIVE_INFINITY;
      let gMaxP = Number.NEGATIVE_INFINITY;
      let internalGapCost = 0;

      for (let start = end - 1; start >= startLo; start--) {
        const c = clusters[start];
        if (c.minP < gMinP) gMinP = c.minP;
        if (c.maxP > gMaxP) gMaxP = c.maxP;
        if (start < end - 1) {
          const gap = adjGap[start];
          const gapNorm = gap / normUnit;
          internalGapCost += gapNorm * 1.45;
          if (gap > lineShortWork * 0.32) {
            const excess = (gap - lineShortWork * 0.32) / normUnit;
            internalGapCost += excess * excess * 10.0;
          }
        }

        const prevCost = dp[k - 1][start];
        if (prevCost >= INF * 0.5) continue;

        const gSpan = gMaxP - gMinP + 1;
        const gCenter = 0.5 * (gMinP + gMaxP);

        // 1) OCR prior center alignment cost
        const centerErr = Math.abs(gCenter - pCen) / normUnit;
        let cost = centerErr * centerErr * (hasExplicitPriors ? 2.4 : 1.5);

        // 2) 1D IoU overlap with explicit WeChatOCR prior box
        if (hasExplicitPriors) {
          const inter = Math.max(0, Math.min(gMaxP + 1, p1) - Math.max(gMinP, p0));
          const union = Math.max(1, gSpan + pSp - inter);
          const iou1d = inter / union;
          cost += (1 - iou1d) * 0.85;
        }

        // 3) Character width / aspect ratio plausibility
        cost += (Math.abs(gSpan - expSp) / normUnit) * 0.6;
        if (gSpan > maxAllowedSp) {
          const over = (gSpan - maxAllowedSp) / normUnit;
          cost += over * over * 8.5;
        } else if (gSpan < minExpectedSp) {
          const under = (minExpectedSp - gSpan) / normUnit;
          cost += under * under * 5.5;
        }

        // 4) Intra-character gap penalty (keeps tight radicals together, separates distinct characters)
        cost += internalGapCost;

        const total = prevCost + cost;
        if (total < dp[k][end]) {
          dp[k][end] = total;
          parent[k][end] = start;
        }
      }
    }
  }

  if (dp[n][m] >= INF * 0.5) {
    return buildFallbackBoxes();
  }

  // Backtrack optimal contiguous groups.
  const groups: AxisCluster[] = new Array(n);
  let curEnd = m;
  for (let k = n; k >= 1; k--) {
    const start = parent[k][curEnd];
    if (start < 0 || start >= curEnd) return buildFallbackBoxes();
    let gMinP = clusters[start].minP;
    let gMaxP = clusters[start].maxP;
    let gMinQ = clusters[start].minQ;
    let gMaxQ = clusters[start].maxQ;
    let gArea = clusters[start].area;
    for (let i = start + 1; i < curEnd; i++) {
      const c = clusters[i];
      if (c.minP < gMinP) gMinP = c.minP;
      if (c.maxP > gMaxP) gMaxP = c.maxP;
      if (c.minQ < gMinQ) gMinQ = c.minQ;
      if (c.maxQ > gMaxQ) gMaxQ = c.maxQ;
      gArea += c.area;
    }
    groups[k - 1] = { minP: gMinP, maxP: gMaxP, minQ: gMinQ, maxQ: gMaxQ, area: gArea };
    curEnd = start;
  }

  // Step 4: Convert groups to neighbor-safe padded normalized boxes + per-character sanity guard.
  const fallbackBoxes = buildFallbackBoxes();
  const results: Array<DetectedBoxRect & { ch: string; confidence: number }> = [];
  let failedSanityCount = 0;

  for (let k = 0; k < n; k++) {
    const g = groups[k];
    const spanP = Math.max(1, g.maxP - g.minP + 1);
    const spanQ = Math.max(1, g.maxQ - g.minQ + 1);
    const desiredPad = Math.max(1, Math.round(Math.max(spanP, spanQ) * 0.08));

    // Neighbor-safe padding: keep clean background margin without crossing halfway into adjacent char ink.
    let fp0 = Math.max(0, g.minP - desiredPad);
    let fp1 = Math.min(primaryLen, g.maxP + 1 + desiredPad);
    if (k > 0 && groups[k - 1].maxP < g.minP) {
      const midLeft = Math.ceil(0.5 * (groups[k - 1].maxP + g.minP));
      fp0 = Math.max(fp0, midLeft);
    }
    if (k < n - 1 && groups[k + 1].minP > g.maxP) {
      const midRight = Math.floor(0.5 * (g.maxP + groups[k + 1].minP)) + 1;
      fp1 = Math.min(fp1, midRight);
    }
    if (fp1 <= fp0) {
      fp0 = g.minP;
      fp1 = g.maxP + 1;
    }

    const fq0 = Math.max(0, g.minQ - desiredPad);
    const fq1 = Math.min(secondaryLen, g.maxQ + 1 + desiredPad);

    const x0 = isVertical ? fq0 : fp0;
    const x1 = isVertical ? fq1 : fp1;
    const y0 = isVertical ? fp0 : fq0;
    const y1 = isVertical ? fp1 : fq1;

    const absX = sx + (x0 / workW) * sw;
    const absY = sy + (y0 / workH) * sh;
    const absW = ((x1 - x0) / workW) * sw;
    const absH = ((y1 - y0) / workH) * sh;

    const aligned: DetectedBoxRect = {
      x: Number(Math.max(0, Math.min(1, absX / imgW)).toFixed(4)),
      y: Number(Math.max(0, Math.min(1, absY / imgH)).toFixed(4)),
      w: Number(Math.max(0.008, Math.min(1, absW / imgW)).toFixed(4)),
      h: Number(Math.max(0.008, Math.min(1, absH / imgH)).toFixed(4)),
    };

    // Per-character sanity check against WeChatOCR prior (catches noisy texture / two-tone bg leaks).
    const priorBox = charPriors[k].box;
    let sanityFailed = false;
    const fillDensity = g.area / Math.max(1, spanP * spanQ);
    if (fillDensity > 0.89 && spanQ >= secondaryLen * 0.94 && spanP >= lineShortWork * 0.65) {
      sanityFailed = true;
    }
    if (!sanityFailed && priorBox && priorBox.w > 0.002 && priorBox.h > 0.002) {
      const lineShortNorm = isVertical ? effectiveLine.w : effectiveLine.h;
      const aCenterP = isVertical ? aligned.y + aligned.h * 0.5 : aligned.x + aligned.w * 0.5;
      const pCenterP = isVertical ? priorBox.y + priorBox.h * 0.5 : priorBox.x + priorBox.w * 0.5;
      const pSpanNorm = isVertical ? priorBox.h : priorBox.w;
      const aSpanNorm = isVertical ? aligned.h : aligned.w;
      const collapsedBoth = aligned.w < priorBox.w * 0.3 && aligned.h < priorBox.h * 0.3;
      const collapsedCjk = isCjkChar(charPriors[k].ch) && aSpanNorm < pSpanNorm * 0.16;
      const exploded = aSpanNorm > Math.max(pSpanNorm * 2.4, lineShortNorm * 2.2);
      const drifted = Math.abs(aCenterP - pCenterP) > Math.max(lineShortNorm * 1.15, pSpanNorm * 1.4);
      if (collapsedBoth || collapsedCjk || exploded || drifted) {
        sanityFailed = true;
      }
    }

    if (sanityFailed) {
      failedSanityCount++;
      results.push(fallbackBoxes[k]);
    } else {
      results.push({
        ...aligned,
        ch: charPriors[k].ch,
        confidence: charPriors[k].confidence ?? 0.92,
      });
    }
  }

  // If > 40% of characters failed sanity on this line, fall back the whole line cleanly to OCR priors.
  if (hasExplicitPriors && failedSanityCount > Math.max(1, Math.floor(n * 0.4))) {
    return fallbackBoxes;
  }

  return results;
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
