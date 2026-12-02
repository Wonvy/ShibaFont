import type { FontRecord } from "../types";

export type ScriptCategory = "all" | "cjk" | "latin" | "symbol";
export type StyleCategory = "all" | "sans" | "serif" | "script" | "mono" | "display";
export type WeightBucket = "all" | "light" | "regular" | "medium" | "bold";
export type FormatFilter = "all" | "ttf" | "otf" | "ttc" | "woff2";
export type LicenseFilter =
  | "all"
  | "safe_commercial"
  | "open_source"
  | "free_commercial"
  | "purchased"
  | "commercial_check"
  | "restricted";

export interface AutoFilterState {
  script: ScriptCategory;
  style: StyleCategory;
  weight: WeightBucket;
  format: FormatFilter;
  italicOnly: boolean;
  variableOnly: boolean;
  license: LicenseFilter;
}

export const DEFAULT_AUTO_FILTERS: AutoFilterState = {
  script: "all",
  style: "all",
  weight: "all",
  format: "all",
  italicOnly: false,
  variableOnly: false,
  license: "all",
};

export interface FontClassification {
  script: Exclude<ScriptCategory, "all">;
  style: Exclude<StyleCategory, "all">;
  weightBucket: Exclude<WeightBucket, "all">;
  format: Exclude<FormatFilter, "all">;
}

export function classifyFont(font: FontRecord): FontClassification {
  const joined = [
    font.displayName,
    font.familyZh || "",
    font.familyEn,
    font.fullName,
    font.postscriptName,
    font.fileName,
    font.tags.join(" "),
  ]
    .join(" ")
    .toLowerCase();

  // 1. Script classification
  let script: Exclude<ScriptCategory, "all"> = "latin";
  if (
    /(symbol|wingding|webding|dingbat|icon|emoji|math|cambria math|marlett|holomdl|segoe mdl|segoe fluent)/.test(
      joined
    )
  ) {
    script = "symbol";
  } else if (
    (font.familyZh && /[\u4e00-\u9fff]/.test(font.familyZh)) ||
    /[\u4e00-\u9fff]/.test(font.displayName) ||
    /(yahei|simsun|simhei|fangsong|kaiti|pingfang|songti|heiti|yuanti|dengxian|fangzheng|source han|noto sans sc|noto serif sc|思源|微软雅黑|黑体|宋体|楷体|仿宋|苹方|方正|汉仪|站酷|阿里巴巴|鸿蒙|oppo|miui)/.test(
      joined
    )
  ) {
    script = "cjk";
  }

  // 2. Style classification
  let style: Exclude<StyleCategory, "all"> = "sans";
  if (
    /(mono|code|consolas|courier|fira code|jetbrains|cascadia|source code|hack|menlo|inconsolata|等宽)/.test(
      joined
    )
  ) {
    style = "mono";
  } else if (
    /(script|hand|brush|cursive|callig|italic|kaiti|fangsong|手写|楷|行书|草书|毛笔|隶书|娃娃|少女)/.test(
      joined
    ) &&
    !font.isItalic
  ) {
    style = "script";
  } else if (
    /(serif|times|georgia|garamond|palatino|cambria|baskerville|didot|bodoni|song|ming|宋体|明体|衬线|小标宋|仿宋)/.test(
      joined
    ) &&
    !/(sans|黑体|无衬线)/.test(joined)
  ) {
    style = "serif";
  } else if (
    /(display|poster|impact|algerian|stenc|comic|chiller|jokerman|papyrus|bauhaus|标题|海报|艺术|美术|卡通|像素|综艺)/.test(
      joined
    )
  ) {
    style = "display";
  } else {
    style = "sans";
  }

  // 3. Weight bucket
  let weightBucket: Exclude<WeightBucket, "all"> = "regular";
  if (font.weightClass <= 300) {
    weightBucket = "light";
  } else if (font.weightClass < 500) {
    weightBucket = "regular";
  } else if (font.weightClass < 650) {
    weightBucket = "medium";
  } else {
    weightBucket = "bold";
  }

  // 4. Format
  const ext = font.fileExt.toLowerCase();
  const format: Exclude<FormatFilter, "all"> =
    ext === "otf"
      ? "otf"
      : ext === "ttc"
        ? "ttc"
        : ext === "woff2"
          ? "woff2"
          : "ttf";

  return { script, style, weightBucket, format };
}

export interface FilterFacets {
  total: number;
  scripts: Record<Exclude<ScriptCategory, "all">, number>;
  styles: Record<Exclude<StyleCategory, "all">, number>;
  weights: Record<Exclude<WeightBucket, "all">, number>;
  formats: Record<Exclude<FormatFilter, "all">, number>;
  italicCount: number;
  variableCount: number;
  freeCommercialCount: number;
  licenses: Record<Exclude<LicenseFilter, "all">, number>;
}

export function isFreeCommercialFont(font: FontRecord): boolean {
  return (
    font.licenseTier === "open_source" || font.licenseTier === "free_commercial"
  );
}

export function isSafeCommercialFont(font: FontRecord): boolean {
  return (
    font.licenseTier === "open_source" ||
    font.licenseTier === "free_commercial" ||
    font.licenseTier === "purchased"
  );
}

export function computeFilterFacets(fonts: FontRecord[]): FilterFacets {
  const facets: FilterFacets = {
    total: fonts.length,
    scripts: { cjk: 0, latin: 0, symbol: 0 },
    styles: { sans: 0, serif: 0, script: 0, mono: 0, display: 0 },
    weights: { light: 0, regular: 0, medium: 0, bold: 0 },
    formats: { ttf: 0, otf: 0, ttc: 0, woff2: 0 },
    italicCount: 0,
    variableCount: 0,
    freeCommercialCount: 0,
    licenses: {
      safe_commercial: 0,
      open_source: 0,
      free_commercial: 0,
      purchased: 0,
      commercial_check: 0,
      restricted: 0,
    },
  };

  for (const font of fonts) {
    const c = classifyFont(font);
    facets.scripts[c.script]++;
    facets.styles[c.style]++;
    facets.weights[c.weightBucket]++;
    facets.formats[c.format]++;
    if (font.isItalic) facets.italicCount++;
    if (font.isVariable) facets.variableCount++;
    if (isFreeCommercialFont(font)) facets.freeCommercialCount++;
    if (isSafeCommercialFont(font)) facets.licenses.safe_commercial++;
    if (font.licenseTier === "open_source") facets.licenses.open_source++;
    else if (font.licenseTier === "free_commercial") facets.licenses.free_commercial++;
    else if (font.licenseTier === "purchased") facets.licenses.purchased++;
    else if (font.licenseTier === "restricted") facets.licenses.restricted++;
    else facets.licenses.commercial_check++;
  }
  return facets;
}

export function matchesAutoFilters(
  font: FontRecord,
  filters: AutoFilterState
): boolean {
  const c = classifyFont(font);
  if (filters.script !== "all" && c.script !== filters.script) return false;
  if (filters.style !== "all" && c.style !== filters.style) return false;
  if (filters.weight !== "all" && c.weightBucket !== filters.weight) return false;
  if (filters.format !== "all" && c.format !== filters.format) return false;
  if (filters.italicOnly && !font.isItalic) return false;
  if (filters.variableOnly && !font.isVariable) return false;
  if (filters.license !== "all") {
    if (filters.license === "safe_commercial") {
      if (!isSafeCommercialFont(font)) return false;
    } else if (font.licenseTier !== filters.license) {
      return false;
    }
  }
  return true;
}

export function hasActiveAutoFilters(filters: AutoFilterState): boolean {
  return (
    filters.script !== "all" ||
    filters.style !== "all" ||
    filters.weight !== "all" ||
    filters.format !== "all" ||
    filters.italicOnly ||
    filters.variableOnly ||
    filters.license !== "all"
  );
}
