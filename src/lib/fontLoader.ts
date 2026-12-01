import type { FontRecord } from "../types";

const loadedFamilyMap = new Map<string, string>();
const inFlightMap = new Map<string, Promise<string>>();
const queue: Array<() => void> = [];
let activeLoads = 0;
const MAX_CONCURRENT = 8;

function scheduleTask(fn: () => void) {
  if (activeLoads < MAX_CONCURRENT) {
    activeLoads++;
    fn();
  } else {
    queue.push(fn);
  }
}

function finishTask() {
  activeLoads = Math.max(0, activeLoads - 1);
  const next = queue.shift();
  if (next) {
    activeLoads++;
    next();
  }
}

export function getCachedCssFamily(font: FontRecord): string {
  const cached = loadedFamilyMap.get(font.id);
  if (cached) return cached;
  if (font.isInstalled || font.isActivated) {
    return `"${font.familyZh || font.familyEn}", "${font.familyEn}", sans-serif`;
  }
  return `"${font.familyZh || font.familyEn}", sans-serif`;
}

export function ensureFontFaceLoaded(
  font: FontRecord,
  apiBaseUrl: string | null
): Promise<string> {
  const cached = loadedFamilyMap.get(font.id);
  if (cached) return Promise.resolve(cached);

  const isBlob = font.filePath.startsWith("blob:");

  // Cloud-only placeholders without local file cannot be streamed yet
  if ((!apiBaseUrl && !isBlob) || font.filePath.startsWith("cloud://")) {
    const fallback = `"${font.familyZh || font.familyEn}", "${font.familyEn}", sans-serif`;
    return Promise.resolve(fallback);
  }

  const existing = inFlightMap.get(font.id);
  if (existing) return existing;

  const cssAlias = `sf_font_${font.id.replace(/[^a-zA-Z0-9_-]/g, "_")}`;
  const promise = new Promise<string>((resolve) => {
    scheduleTask(async () => {
      try {
        const url = isBlob
          ? font.filePath
          : `${apiBaseUrl}/api/v1/fonts/${encodeURIComponent(font.id)}/file`;
        const face = new FontFace(cssAlias, `url("${url}")`);
        const loadedFace = await face.load();
        document.fonts.add(loadedFace);
        const fam = `"${cssAlias}", "${font.familyZh || font.familyEn}", "${font.familyEn}", sans-serif`;
        loadedFamilyMap.set(font.id, fam);
        resolve(fam);
      } catch {
        const fallback = `"${font.familyZh || font.familyEn}", "${font.familyEn}", sans-serif`;
        loadedFamilyMap.set(font.id, fallback);
        resolve(fallback);
      } finally {
        inFlightMap.delete(font.id);
        finishTask();
      }
    });
  });

  inFlightMap.set(font.id, promise);
  return promise;
}
