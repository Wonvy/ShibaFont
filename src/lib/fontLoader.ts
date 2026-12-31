import type { FontRecord } from "../types";

export type FontFaceLoadStatus = "idle" | "loading" | "loaded" | "error";
export type FontFaceLoadMode = "preview" | "full";
export type FontFaceLoadQuality = "none" | "subset" | "full";

export interface FontFaceLoadResult {
  cssFamily: string;
  status: FontFaceLoadStatus;
  quality: FontFaceLoadQuality;
}

export interface FontFaceAcquireHandle {
  promise: Promise<FontFaceLoadResult>;
  cancel: () => void;
}

const PREVIEW_BASE_CHARS =
  " !\"#$%&'()*+,-./0123456789:;<=>?@" +
  "ABCDEFGHIJKLMNOPQRSTUVWXYZ[\\]^_`" +
  "abcdefghijklmnopqrstuvwxyz{|}~" +
  "，。、·！？：；（）「」《》【】—…“”‘’" +
  "山川湖海，排版之美 · Design Typography 0123456789" +
  "万物生长 · SHIBAFONT STUDIO 2026" +
  "CRAFTED TYPE · SHIBAFONT STUDIO 2026" +
  "字形之美 ShibaFont 0123" +
  "Typography Specimen ShibaFont 0123" +
  "永龙字AgR8&";

const PREVIEW_BASE_CHARSET = new Set<string>(Array.from(PREVIEW_BASE_CHARS));

export function isPreviewBaseChar(ch: string): boolean {
  return PREVIEW_BASE_CHARSET.has(ch);
}

interface InFlightJob {
  reqKey: string;
  font: FontRecord;
  apiBaseUrl: string | null;
  mode: FontFaceLoadMode;
  refCount: number;
  started: boolean;
  cancelled: boolean;
  finished: boolean;
  controller: AbortController;
  promise: Promise<FontFaceLoadResult>;
  resolve: (res: FontFaceLoadResult) => void;
}

interface LoadedFaceEntry {
  cssFamily: string;
  face: FontFace;
  bytes: number;
}

const MAX_LOADED_FULL_FACES = 120;
const MIN_KEPT_FULL_FACES = 48;
const MAX_LOADED_FULL_BYTES = 256 * 1024 * 1024; // 256 MB soft cap to avoid WebView2 OOM
const MAX_LOADED_SUBSET_FACES = 320;

const loadedFullMap = new Map<string, LoadedFaceEntry>();
const loadedSubsetMap = new Map<string, LoadedFaceEntry>();
let loadedFullBytes = 0;
const failedRequestMap = new Map<string, string | null>();
const inFlightMap = new Map<string, InFlightJob>();
const queue: InFlightJob[] = [];
let activeLoads = 0;
const MAX_CONCURRENT = 6;

function touchFaceEntry(
  map: Map<string, LoadedFaceEntry>,
  fontId: string
): LoadedFaceEntry | undefined {
  const entry = map.get(fontId);
  if (!entry) return undefined;
  map.delete(fontId);
  map.set(fontId, entry);
  return entry;
}

function removeFontFaceQuietly(face: FontFace): void {
  try {
    document.fonts.delete(face);
  } catch {
    // Ignore if browser already detached the font set.
  }
}

function storeLoadedFace(
  fontId: string,
  quality: FontFaceLoadQuality,
  cssFamily: string,
  face: FontFace,
  bytes: number
): void {
  if (quality === "full") {
    const prev = loadedFullMap.get(fontId);
    if (prev) {
      loadedFullBytes = Math.max(0, loadedFullBytes - prev.bytes);
      removeFontFaceQuietly(prev.face);
      loadedFullMap.delete(fontId);
    }
    const prevSub = loadedSubsetMap.get(fontId);
    if (prevSub) {
      removeFontFaceQuietly(prevSub.face);
      loadedSubsetMap.delete(fontId);
    }
    loadedFullMap.set(fontId, { cssFamily, face, bytes });
    loadedFullBytes += bytes;

    while (
      loadedFullMap.size > MAX_LOADED_FULL_FACES ||
      (loadedFullBytes > MAX_LOADED_FULL_BYTES && loadedFullMap.size > MIN_KEPT_FULL_FACES)
    ) {
      const oldest = loadedFullMap.entries().next().value as
        | [string, LoadedFaceEntry]
        | undefined;
      if (!oldest) break;
      const [oldId, oldEntry] = oldest;
      loadedFullMap.delete(oldId);
      loadedFullBytes = Math.max(0, loadedFullBytes - oldEntry.bytes);
      removeFontFaceQuietly(oldEntry.face);
    }
  } else {
    const prev = loadedSubsetMap.get(fontId);
    if (prev) {
      removeFontFaceQuietly(prev.face);
      loadedSubsetMap.delete(fontId);
    }
    loadedSubsetMap.set(fontId, { cssFamily, face, bytes });
    while (loadedSubsetMap.size > MAX_LOADED_SUBSET_FACES) {
      const oldest = loadedSubsetMap.entries().next().value as
        | [string, LoadedFaceEntry]
        | undefined;
      if (!oldest) break;
      const [oldId, oldEntry] = oldest;
      loadedSubsetMap.delete(oldId);
      removeFontFaceQuietly(oldEntry.face);
    }
  }
}

function scheduleJob(job: InFlightJob, runner: (job: InFlightJob) => void) {
  if (activeLoads < MAX_CONCURRENT) {
    activeLoads++;
    runner(job);
  } else {
    queue.push(job);
  }
}

function finishTask(runner: (job: InFlightJob) => void) {
  activeLoads = Math.max(0, activeLoads - 1);
  while (queue.length > 0) {
    const next = queue.shift()!;
    if (next.cancelled || next.finished) {
      continue;
    }
    activeLoads++;
    runner(next);
    return;
  }
}

function fallbackFamily(font: FontRecord): string {
  if (font.isInstalled || font.isActivated) {
    return `"${font.familyZh || font.familyEn}", "${font.familyEn}", sans-serif`;
  }
  return `"${font.familyZh || font.familyEn}", sans-serif`;
}

function makeReqKey(fontId: string, mode: FontFaceLoadMode): string {
  return `${fontId}:${mode}`;
}

export function isCloudFont(font: FontRecord): boolean {
  return (
    font.sourceType === "cloud" ||
    font.sourceType === "public" ||
    font.filePath.startsWith("cloud://")
  );
}

export function isCloudPreviewUnloaded(
  font: FontRecord,
  status: FontFaceLoadStatus
): boolean {
  return (
    isCloudFont(font) &&
    !font.isInstalled &&
    !font.isActivated &&
    status !== "loaded"
  );
}

/**
 * Whether a font card's preview face has not finished loading yet.
 * Installed / activated OS fonts that fail FontFace parsing still render via the OS
 * family, so only `idle` / `loading` keeps them greyed out.
 */
export function isPreviewUnloaded(
  font: FontRecord,
  status: FontFaceLoadStatus
): boolean {
  if (status === "loaded") return false;
  if (status === "error" && (font.isInstalled || font.isActivated)) return false;
  return true;
}

export function canUsePreviewSubset(font: FontRecord, text: string): boolean {
  if (
    !isCloudFont(font) ||
    !font.filePath.startsWith("cloud://") ||
    font.isInstalled ||
    font.isActivated
  ) {
    return false;
  }
  if (!font.previewKey || !font.previewKey.trim()) {
    return false;
  }
  const extraChars = new Set<string>(
    Array.from(
      `${font.displayName}${font.familyZh || ""}${font.familyEn}${font.subfamily}`
    )
  );
  for (const ch of text) {
    if (/\s/.test(ch)) continue;
    if (!PREVIEW_BASE_CHARSET.has(ch) && !extraChars.has(ch)) {
      return false;
    }
  }
  return true;
}

export function invalidateFontFaceFailure(fontId: string): void {
  failedRequestMap.delete(makeReqKey(fontId, "preview"));
  failedRequestMap.delete(makeReqKey(fontId, "full"));
}

export function getCachedFontFaceState(
  font: FontRecord,
  desiredMode: FontFaceLoadMode = "full"
): FontFaceLoadResult {
  const full = touchFaceEntry(loadedFullMap, font.id);
  if (full) {
    return { cssFamily: full.cssFamily, status: "loaded", quality: "full" };
  }
  const subset = touchFaceEntry(loadedSubsetMap, font.id);
  if (desiredMode === "preview" && subset) {
    return { cssFamily: subset.cssFamily, status: "loaded", quality: "subset" };
  }
  const reqKey = makeReqKey(font.id, desiredMode);
  if (inFlightMap.has(reqKey) || inFlightMap.has(makeReqKey(font.id, "full"))) {
    return {
      cssFamily: subset?.cssFamily || fallbackFamily(font),
      status: "loading",
      quality: subset ? "subset" : "none",
    };
  }
  if (failedRequestMap.has(reqKey)) {
    return {
      cssFamily: subset?.cssFamily || fallbackFamily(font),
      status: "error",
      quality: subset ? "subset" : "none",
    };
  }
  return {
    cssFamily: fallbackFamily(font),
    status: "idle",
    quality: "none",
  };
}

export function getCachedCssFamily(font: FontRecord): string {
  const full = touchFaceEntry(loadedFullMap, font.id);
  if (full) return full.cssFamily;
  const subset = touchFaceEntry(loadedSubsetMap, font.id);
  if (subset) return subset.cssFamily;
  return fallbackFamily(font);
}

function getBestCachedResult(
  font: FontRecord,
  status: FontFaceLoadStatus
): FontFaceLoadResult {
  const full = touchFaceEntry(loadedFullMap, font.id);
  if (full) {
    return { cssFamily: full.cssFamily, status: "loaded", quality: "full" };
  }
  const subset = touchFaceEntry(loadedSubsetMap, font.id);
  if (subset) {
    return {
      cssFamily: subset.cssFamily,
      status: status === "error" ? "error" : "loaded",
      quality: "subset",
    };
  }
  return { cssFamily: fallbackFamily(font), status, quality: "none" };
}

function buildFontFaceDescriptors(
  font: FontRecord
): FontFaceDescriptors | undefined {
  if (!font.isVariable || !font.variableAxes || font.variableAxes.length === 0) {
    return undefined;
  }
  const desc: FontFaceDescriptors = {};
  for (const ax of font.variableAxes) {
    if (ax.tag === "wght" && ax.maxValue > ax.minValue) {
      const minW = Math.max(1, Math.min(1000, Math.round(ax.minValue)));
      const maxW = Math.max(minW, Math.min(1000, Math.round(ax.maxValue)));
      desc.weight = `${minW} ${maxW}`;
    } else if (ax.tag === "wdth" && ax.maxValue > ax.minValue) {
      const minS = Math.max(1, Math.round(ax.minValue * 10) / 10);
      const maxS = Math.max(minS, Math.round(ax.maxValue * 10) / 10);
      desc.stretch = `${minS}% ${maxS}%`;
    }
  }
  return Object.keys(desc).length > 0 ? desc : undefined;
}

function runJob(job: InFlightJob) {
  if (job.cancelled) {
    job.finished = true;
    if (inFlightMap.get(job.reqKey) === job) {
      inFlightMap.delete(job.reqKey);
    }
    job.resolve(getBestCachedResult(job.font, "idle"));
    finishTask(runJob);
    return;
  }

  job.started = true;
  const { font, apiBaseUrl, mode } = job;
  const isBlob = font.filePath.startsWith("blob:");
  const cleanId = font.id.replace(/[^a-zA-Z0-9_-]/g, "_");

  (async () => {
    try {
      const baseUrl = isBlob
        ? font.filePath
        : `${apiBaseUrl}/api/v1/fonts/${encodeURIComponent(font.id)}/file`;
      const url =
        !isBlob && mode === "preview" ? `${baseUrl}?mode=preview` : baseUrl;

      const resp = await fetch(url, { signal: job.controller.signal });
      if (!resp.ok) {
        throw new Error(`HTTP ${resp.status}`);
      }
      const headerMode = resp.headers.get("X-ShibaFont-Preview");
      const quality: FontFaceLoadQuality = isBlob
        ? "full"
        : headerMode === "subset"
          ? "subset"
          : "full";

      const buffer = await resp.arrayBuffer();
      if (job.cancelled || job.controller.signal.aborted) {
        job.resolve(getBestCachedResult(font, "idle"));
        return;
      }

      const cssAlias =
        quality === "subset" ? `sf_sub_${cleanId}` : `sf_font_${cleanId}`;
      const descriptors = quality === "full" ? buildFontFaceDescriptors(font) : undefined;
      let face: FontFace;
      try {
        face = descriptors
          ? new FontFace(cssAlias, buffer, descriptors)
          : new FontFace(cssAlias, buffer);
      } catch {
        face = new FontFace(cssAlias, buffer);
      }
      const loadedFace = await face.load();
      document.fonts.add(loadedFace);

      const fam = `"${cssAlias}", "${font.familyZh || font.familyEn}", "${font.familyEn}", sans-serif`;
      storeLoadedFace(font.id, quality, fam, loadedFace, buffer.byteLength);
      failedRequestMap.delete(job.reqKey);
      job.resolve({ cssFamily: fam, status: "loaded", quality });
    } catch (err) {
      const aborted =
        job.cancelled ||
        job.controller.signal.aborted ||
        (err instanceof DOMException && err.name === "AbortError");
      if (aborted) {
        job.resolve(getBestCachedResult(font, "idle"));
      } else {
        failedRequestMap.set(job.reqKey, apiBaseUrl);
        job.resolve(getBestCachedResult(font, "error"));
      }
    } finally {
      job.finished = true;
      if (inFlightMap.get(job.reqKey) === job) {
        inFlightMap.delete(job.reqKey);
      }
      finishTask(runJob);
    }
  })();
}

export function acquireFontFace(
  font: FontRecord,
  apiBaseUrl: string | null,
  options?: { mode?: FontFaceLoadMode; dwellMs?: number }
): FontFaceAcquireHandle {
  const mode: FontFaceLoadMode = options?.mode ?? "full";
  const dwellMs = options?.dwellMs ?? 0;

  const full = touchFaceEntry(loadedFullMap, font.id);
  if (full) {
    return {
      promise: Promise.resolve({
        cssFamily: full.cssFamily,
        status: "loaded",
        quality: "full",
      }),
      cancel: () => {},
    };
  }
  if (mode === "preview") {
    const subset = touchFaceEntry(loadedSubsetMap, font.id);
    if (subset) {
      return {
        promise: Promise.resolve({
          cssFamily: subset.cssFamily,
          status: "loaded",
          quality: "subset",
        }),
        cancel: () => {},
      };
    }
  }

  const isBlob = font.filePath.startsWith("blob:");
  if (!apiBaseUrl && !isBlob) {
    return {
      promise: Promise.resolve(getBestCachedResult(font, "error")),
      cancel: () => {},
    };
  }

  const reqKey = makeReqKey(font.id, mode);
  if (
    failedRequestMap.has(reqKey) &&
    failedRequestMap.get(reqKey) === apiBaseUrl
  ) {
    return {
      promise: Promise.resolve(getBestCachedResult(font, "error")),
      cancel: () => {},
    };
  }

  const attachToJob = (): { promise: Promise<FontFaceLoadResult>; detach: () => void } => {
    let job = inFlightMap.get(reqKey);
    if (job && !job.cancelled && !job.finished) {
      job.refCount++;
    } else {
      let resolveFn!: (res: FontFaceLoadResult) => void;
      const promise = new Promise<FontFaceLoadResult>((resolve) => {
        resolveFn = resolve;
      });
      job = {
        reqKey,
        font,
        apiBaseUrl,
        mode,
        refCount: 1,
        started: false,
        cancelled: false,
        finished: false,
        controller: new AbortController(),
        promise,
        resolve: resolveFn,
      };
      inFlightMap.set(reqKey, job);
      scheduleJob(job, runJob);
    }

    const boundJob = job;
    let detached = false;
    const detach = () => {
      if (detached) return;
      detached = true;
      boundJob.refCount = Math.max(0, boundJob.refCount - 1);
      if (boundJob.refCount === 0 && !boundJob.finished) {
        boundJob.cancelled = true;
        if (inFlightMap.get(boundJob.reqKey) === boundJob) {
          inFlightMap.delete(boundJob.reqKey);
        }
        if (!boundJob.started) {
          const idx = queue.indexOf(boundJob);
          if (idx >= 0) {
            queue.splice(idx, 1);
          }
          boundJob.finished = true;
          boundJob.resolve(getBestCachedResult(boundJob.font, "idle"));
        } else {
          boundJob.controller.abort();
        }
      }
    };

    return { promise: boundJob.promise, detach };
  };

  if (dwellMs <= 0) {
    const attached = attachToJob();
    return { promise: attached.promise, cancel: attached.detach };
  }

  let timerId: number | null = null;
  let cancelAttached: (() => void) | null = null;
  let cancelledBeforeDwell = false;
  let resolveOuter!: (res: FontFaceLoadResult) => void;
  const outerPromise = new Promise<FontFaceLoadResult>((resolve) => {
    resolveOuter = resolve;
  });

  timerId = window.setTimeout(() => {
    timerId = null;
    if (cancelledBeforeDwell) return;
    const attached = attachToJob();
    cancelAttached = attached.detach;
    attached.promise.then(resolveOuter);
  }, dwellMs);

  const cancel = () => {
    if (timerId !== null) {
      window.clearTimeout(timerId);
      timerId = null;
      cancelledBeforeDwell = true;
      resolveOuter(getBestCachedResult(font, "idle"));
      return;
    }
    cancelledBeforeDwell = true;
    if (cancelAttached) {
      cancelAttached();
      cancelAttached = null;
    }
  };

  return { promise: outerPromise, cancel };
}

export function ensureFontFaceLoadedWithStatus(
  font: FontRecord,
  apiBaseUrl: string | null,
  mode: FontFaceLoadMode = "full"
): Promise<FontFaceLoadResult> {
  return acquireFontFace(font, apiBaseUrl, { mode, dwellMs: 0 }).promise;
}

export function ensureFontFaceLoaded(
  font: FontRecord,
  apiBaseUrl: string | null
): Promise<string> {
  return ensureFontFaceLoadedWithStatus(font, apiBaseUrl, "full").then(
    (res) => res.cssFamily
  );
}
