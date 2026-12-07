import type { FontRecord } from "../types";

export type ScriptValue =
  | "zh_hans"
  | "zh_hant"
  | "ja"
  | "ko"
  | "en"
  | "symbol";
export type ScriptCategory = "all" | ScriptValue;

/** Custom curator-defined styles are stored as `custom:<name>` (validated in Rust too). */
export type CustomStyleCategory = `custom:${string}`;
export type StyleValue = CustomStyleCategory;
export type StyleCategory = "all" | "none" | StyleValue;

export type WeightBucket = "all" | "light" | "regular" | "medium" | "bold";
export type FontShapeFilter =
  | "all"
  | "light"
  | "regular"
  | "medium"
  | "bold"
  | "italic"
  | "variable";
export type FormatFilter = "all" | "ttf" | "otf" | "ttc" | "woff2";
export type BrandCategory =
  | "all"
  | "founder"
  | "hanyi"
  | "dynafont"
  | "zaozi"
  | "zihun"
  | "ruizi"
  | "arphic"
  | "source_noto"
  | "alibaba"
  | "zcool"
  | "tech_brands"
  | "indie_free"
  | "system_cjk"
  | "other";
export type CloudFilter = "all" | "on_cloud" | "local_only";
export type SystemOsFilter =
  | "all"
  | "any_default"
  | "os_commercial"
  | "windows"
  | "macos"
  | "both_os"
  | "non_default";
export type LicenseFilter =
  | "all"
  | "safe_commercial"
  | "open_source"
  | "free_commercial"
  | "purchased"
  | "system"
  | "commercial_check"
  | "restricted";

export interface AutoFilterState {
  script: ScriptCategory;
  style: StyleCategory;
  shape: FontShapeFilter;
  format: FormatFilter;
  brand: BrandCategory;
  license: LicenseFilter;
  systemOs: SystemOsFilter;
  cloud: CloudFilter;
}

export const DEFAULT_AUTO_FILTERS: AutoFilterState = {
  script: "all",
  style: "all",
  shape: "all",
  format: "all",
  brand: "all",
  license: "all",
  systemOs: "all",
  cloud: "all",
};

export const BRAND_CATEGORIES: Exclude<BrandCategory, "all">[] = [
  "founder",
  "hanyi",
  "dynafont",
  "zaozi",
  "zihun",
  "ruizi",
  "arphic",
  "source_noto",
  "alibaba",
  "zcool",
  "tech_brands",
  "indie_free",
  "system_cjk",
  "other",
];

/** Built-in style categories have been removed; all style categories are server/curator-defined custom styles. */
export const STYLE_CATEGORIES: StyleValue[] = [];

export const SCRIPT_CATEGORIES: ScriptValue[] = [
  "zh_hans",
  "zh_hant",
  "ja",
  "ko",
  "en",
  "symbol",
];

export const BRAND_LABEL_KEYS: Record<Exclude<BrandCategory, "all">, string> = {
  founder: "brand.founder",
  hanyi: "brand.hanyi",
  dynafont: "brand.dynafont",
  zaozi: "brand.zaozi",
  zihun: "brand.zihun",
  ruizi: "brand.ruizi",
  arphic: "brand.arphic",
  source_noto: "brand.sourceNoto",
  alibaba: "brand.alibaba",
  zcool: "brand.zcool",
  tech_brands: "brand.techBrands",
  indie_free: "brand.indieFree",
  system_cjk: "brand.systemCjk",
  other: "brand.other",
};

export const SCRIPT_LABEL_KEYS: Record<ScriptValue, string> = {
  zh_hans: "filter.scriptZhHans",
  zh_hant: "filter.scriptZhHant",
  ja: "filter.scriptJa",
  ko: "filter.scriptKo",
  en: "filter.scriptEn",
  symbol: "filter.scriptSymbol",
};

const BRAND_SET = new Set<string>(BRAND_CATEGORIES);
const SCRIPT_SET = new Set<string>(SCRIPT_CATEGORIES);

export const CUSTOM_STYLE_PREFIX = "custom:";
export const CUSTOM_STYLE_MAX_LEN = 24;

export function normalizeCustomStyleName(raw: string): string {
  return raw
    .replace(/[\u0000-\u001f\u007f]/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, CUSTOM_STYLE_MAX_LEN);
}

export function isCustomStyle(value: string | null | undefined): value is CustomStyleCategory {
  return (
    typeof value === "string" &&
    value.startsWith(CUSTOM_STYLE_PREFIX) &&
    normalizeCustomStyleName(value.slice(CUSTOM_STYLE_PREFIX.length)).length > 0
  );
}

export function isValidStyleValue(value: string | null | undefined): value is StyleValue {
  return isCustomStyle(value);
}

export function customStyleValue(name: string): CustomStyleCategory {
  return `${CUSTOM_STYLE_PREFIX}${normalizeCustomStyleName(name)}`;
}

export function customStyleName(value: string): string {
  return value.startsWith(CUSTOM_STYLE_PREFIX) ? value.slice(CUSTOM_STYLE_PREFIX.length) : value;
}

/** Human label for any style value (custom -> its own name; empty/none -> unclassified). */
export function styleLabel(
  value: string | null | undefined,
  t: (key: string) => string
): string {
  if (!value || value === "none") return t("filter.styleUnclassified");
  if (isCustomStyle(value)) return customStyleName(value);
  return t("filter.styleUnclassified");
}

/** Parse a comma-separated or single script token string into normalized ScriptValue[]. */
export function parseScriptTokens(raw: string | null | undefined): ScriptValue[] {
  if (!raw || typeof raw !== "string") return [];
  const out: ScriptValue[] = [];
  for (const part of raw.split(/[,;\s]+/)) {
    const clean = part.trim().toLowerCase();
    if (!clean) continue;
    let mapped: string = clean;
    if (clean === "cjk") mapped = "zh_hans";
    else if (clean === "latin") mapped = "en";
    if (SCRIPT_SET.has(mapped) && !out.includes(mapped as ScriptValue)) {
      out.push(mapped as ScriptValue);
    }
  }
  return out;
}

export function formatScriptsLabel(
  scripts: ScriptValue[],
  t: (key: string) => string
): string {
  if (!scripts.length) return t(SCRIPT_LABEL_KEYS.en);
  return scripts.map((s) => t(SCRIPT_LABEL_KEYS[s])).join(" / ");
}

/** Must stay identical to Rust `db::font_family_match_key` so curator rows match registry families. */
export function getNormalizedFamilyKey(font: FontRecord): string {
  const raw =
    (font.familyZh && font.familyZh.trim()) ||
    (font.familyEn && font.familyEn.trim()) ||
    font.displayName.trim();
  // Strip accidental trailing font format suffixes (e.g. from double-extension `.ttf.woff2` files)
  const preferred = raw.replace(/(?:\.(?:ttf|otf|ttc|woff2|woff))+$/i, "");
  const norm = preferred.toLowerCase().replace(/[\s\-_.]+/g, "");
  return norm || font.displayName.trim().toLowerCase();
}

export interface FontClassification {
  /** Primary detected/overridden language */
  script: ScriptValue;
  /** All supported languages (e.g. ["zh_hans", "zh_hant"] for SC+TC fonts) */
  scripts: ScriptValue[];
  /** Curator/server-defined custom style category, or null when unclassified */
  style: StyleValue | null;
  weightBucket: Exclude<WeightBucket, "all">;
  format: Exclude<FormatFilter, "all">;
  brand: Exclude<BrandCategory, "all">;
}

export function classifyFontBrand(
  font: FontRecord
): Exclude<BrandCategory, "all"> {
  if (font.brandOverride && BRAND_SET.has(font.brandOverride)) {
    return font.brandOverride as Exclude<BrandCategory, "all">;
  }
  const text = [
    font.displayName,
    font.familyZh || "",
    font.familyEn,
    font.fullName,
    font.postscriptName,
    font.fileName,
    font.copyright || "",
    font.tags.join(" "),
  ]
    .join(" ")
    .toLowerCase();

  if (/(方正|founder|\bfz[a-z0-9_-]{2,})/i.test(text)) {
    return "founder";
  }
  if (/(汉仪|hanyi|\bhy[a-z0-9_-]{2,})/i.test(text)) {
    return "hanyi";
  }
  if (/(华康|dynacomware|dynafont|\bdf[a-z0-9_-]{2,})/i.test(text)) {
    return "dynafont";
  }
  if (/(造字工房|makefont|\bmf[a-z0-9_-]{2,})/i.test(text)) {
    return "zaozi";
  }
  if (/(字魂|zihun)/i.test(text)) {
    return "zihun";
  }
  if (/(锐字|reeji|ruizi)/i.test(text)) {
    return "ruizi";
  }
  if (/(文鼎|arphic|ar\s*pl)/i.test(text)) {
    return "arphic";
  }
  if (/(思源|source\s*han|\bnoto\s*(sans|serif|mono|kufi|nastaliq|cjk))/i.test(text)) {
    return "source_noto";
  }
  if (/(阿里|普惠体|puhuiti|alimama|钉钉|dingtalk)/i.test(text)) {
    return "alibaba";
  }
  if (/(站酷|zcool)/i.test(text)) {
    return "zcool";
  }
  if (
    /(鸿蒙|harmonyos|小米|misans|oppo\s*sans|vivo\s*sans|腾讯|tencent|京东|jdzhengqing|honor\s*sans|荣耀|金山|kingsoft|字节|douyin|百度|baidu|美团|meituan)/i.test(
      text
    )
  ) {
    return "tech_brands";
  }
  if (
    /(霞鹜|lxgw|得意黑|smiley\s*sans|仓耳|tsanger|庞门正道|优设|youshe|杨任东|汇文|huiwen|更纱|sarasa|沐瑶|寒蝉|荆南|鸿雷|江西拙楷|猫啃|maoken|千图|字制区|三极|极字|胡晓波)/i.test(
      text
    )
  ) {
    return "indie_free";
  }
  if (
    font.systemFont ||
    /(微软雅黑|microsoft yahei|苹方|pingfang|冬青|hiragino|等线|dengxian|\bst(songti|heiti|kaiti|fangsong|xihei|zhongsong|caiyun|hupo|xingkai|xinwei|lisu)\b|\b(simsun|nsimsun|simhei|kaiti|fangsong|youyuan|lishu)\b)/i.test(
      text
    )
  ) {
    return "system_cjk";
  }
  return "other";
}

/**
 * Classification is pure for a given record object, and the library replaces records on
 * every refresh, so results are cached per object (facets + filtering call this 2-3x per
 * font on every keystroke).
 */
const classificationCache = new WeakMap<FontRecord, FontClassification>();

export function classifyFont(font: FontRecord): FontClassification {
  const cached = classificationCache.get(font);
  if (cached) return cached;
  const result = classifyFontUncached(font);
  classificationCache.set(font, result);
  return result;
}

function detectScriptsFromMetadataFallback(font: FontRecord, joined: string): ScriptValue[] {
  if (
    /(symbol|wingding|webding|dingbat|icon|emoji|math|cambria math|marlett|holomdl|segoe mdl|segoe fluent)/.test(
      joined
    )
  ) {
    return ["symbol"];
  }

  const out: ScriptValue[] = [];
  const rawNames = [font.displayName, font.familyZh || "", font.familyEn, font.fullName, font.fileName].join(" ");
  if (
    /\b(tc|hant|big5|hk|tw)\b/.test(joined) ||
    /(繁|正體|正体|香港|台湾|台灣|微軟正黑|新細明|標楷)/.test(rawNames)
  ) {
    out.push("zh_hant");
  }
  if (
    /\b(sc|hans|gb2312|gbk|gb18030)\b/.test(joined) ||
    /(简|簡|微软雅黑|宋体|黑体|楷体|仿宋|等线|方正|汉仪|站酷|阿里巴巴|普惠体|鸿蒙|苹方)/.test(rawNames)
  ) {
    if (!out.includes("zh_hans")) out.push("zh_hans");
  }
  if (
    /\b(jp|japan|mincho|gothic|meiryo|hiragino|yu gothic|yu mincho)\b/.test(joined) ||
    /[\u3040-\u30ff]/.test(rawNames) ||
    /(明朝|日文|日语)/.test(rawNames)
  ) {
    out.push("ja");
  }
  if (
    /\b(kr|korean|hangul|malgun|batang|gulim|dotum)\b/.test(joined) ||
    /[\uac00-\ud7af]/.test(rawNames)
  ) {
    out.push("ko");
  }

  if (out.length > 0) return out;

  if (
    (font.familyZh && /[\u4e00-\u9fff]/.test(font.familyZh)) ||
    /[\u4e00-\u9fff]/.test(font.displayName) ||
    /(yahei|simsun|simhei|fangsong|kaiti|pingfang|songti|heiti|yuanti|dengxian|fangzheng|source han|noto sans sc|noto serif sc|思源)/.test(
      joined
    )
  ) {
    return ["zh_hans"];
  }
  return ["en"];
}

function classifyFontUncached(font: FontRecord): FontClassification {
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

  // 1. Multi-language script detection (curated override > SFNT cmap detectedScripts > name fallback)
  let scripts = parseScriptTokens(font.scriptOverride);
  if (scripts.length === 0 && Array.isArray(font.detectedScripts) && font.detectedScripts.length > 0) {
    const parsed: ScriptValue[] = [];
    for (const s of font.detectedScripts) {
      for (const tok of parseScriptTokens(s)) {
        if (!parsed.includes(tok)) parsed.push(tok);
      }
    }
    scripts = parsed;
  }
  if (scripts.length === 0) {
    scripts = detectScriptsFromMetadataFallback(font, joined);
  }
  const script: ScriptValue = scripts[0] || "en";

  // 2. Style classification: custom styles only (no built-in auto classification)
  const style: StyleValue | null = isCustomStyle(font.styleOverride)
    ? font.styleOverride
    : null;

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

  const brand = classifyFontBrand(font);

  return { script, scripts, style, weightBucket, format, brand };
}

export interface FilterFacets {
  total: number;
  scripts: Record<ScriptValue, number>;
  /** Counts for curator/server-defined `custom:*` styles present in the library. */
  customStyles: Record<string, number>;
  unclassifiedStyleCount: number;
  shapes: Record<Exclude<FontShapeFilter, "all">, number>;
  formats: Record<Exclude<FormatFilter, "all">, number>;
  brands: Record<Exclude<BrandCategory, "all">, number>;
  freeCommercialCount: number;
  licenses: Record<Exclude<LicenseFilter, "all">, number>;
  systemOs: Record<Exclude<SystemOsFilter, "all">, number>;
  onCloudCount: number;
}

/** Font is in the cloud: uploaded/synced from here, or a cloud/public-catalog entry. */
export function isOnCloud(font: FontRecord): boolean {
  return font.cloudSynced || font.sourceType === "cloud" || font.sourceType === "public";
}

export function isWindowsDefaultFont(font: FontRecord): boolean {
  return Boolean(font.systemFont?.platforms.includes("windows"));
}

export function isMacosDefaultFont(font: FontRecord): boolean {
  return Boolean(font.systemFont?.platforms.includes("macos"));
}

export function isBothOsDefaultFont(font: FontRecord): boolean {
  return isWindowsDefaultFont(font) && isMacosDefaultFont(font);
}

export function isAnyOsDefaultFont(font: FontRecord): boolean {
  return Boolean(font.systemFont && font.systemFont.platforms.length > 0);
}

/** Windows / macOS default font that is commercially usable on the current OS (or manually verified safe). */
export function isCommercialOsDefaultFont(font: FontRecord): boolean {
  return isAnyOsDefaultFont(font) && isSafeCommercialFont(font);
}

/** Compact OS badge label for font cards ("Win·Mac" | "Win" | "Mac" | null). */
export function formatSystemOsBadge(font: FontRecord): string | null {
  const win = isWindowsDefaultFont(font);
  const mac = isMacosDefaultFont(font);
  if (win && mac) return "Win·Mac";
  if (win) return "Win";
  if (mac) return "Mac";
  return null;
}

export function isFreeCommercialFont(font: FontRecord): boolean {
  return (
    font.licenseTier === "open_source" || font.licenseTier === "free_commercial"
  );
}

/** Usable commercially in design output: open / free / purchased, or bundled with the OS. */
export function isSafeCommercialFont(font: FontRecord): boolean {
  return (
    font.licenseTier === "open_source" ||
    font.licenseTier === "free_commercial" ||
    font.licenseTier === "purchased" ||
    font.licenseTier === "system"
  );
}

export function computeFilterFacets(fonts: FontRecord[]): FilterFacets {
  const facets: FilterFacets = {
    total: fonts.length,
    scripts: { zh_hans: 0, zh_hant: 0, ja: 0, ko: 0, en: 0, symbol: 0 },
    customStyles: {},
    unclassifiedStyleCount: 0,
    shapes: {
      light: 0,
      regular: 0,
      medium: 0,
      bold: 0,
      italic: 0,
      variable: 0,
    },
    formats: { ttf: 0, otf: 0, ttc: 0, woff2: 0 },
    brands: {
      founder: 0,
      hanyi: 0,
      dynafont: 0,
      zaozi: 0,
      zihun: 0,
      ruizi: 0,
      arphic: 0,
      source_noto: 0,
      alibaba: 0,
      zcool: 0,
      tech_brands: 0,
      indie_free: 0,
      system_cjk: 0,
      other: 0,
    },
    freeCommercialCount: 0,
    licenses: {
      safe_commercial: 0,
      open_source: 0,
      free_commercial: 0,
      purchased: 0,
      system: 0,
      commercial_check: 0,
      restricted: 0,
    },
    systemOs: {
      any_default: 0,
      os_commercial: 0,
      windows: 0,
      macos: 0,
      both_os: 0,
      non_default: 0,
    },
    onCloudCount: 0,
  };

  for (const font of fonts) {
    const c = classifyFont(font);
    for (const s of c.scripts) {
      facets.scripts[s]++;
    }
    if (c.style) {
      facets.customStyles[c.style] = (facets.customStyles[c.style] || 0) + 1;
    } else {
      facets.unclassifiedStyleCount++;
    }
    facets.shapes[c.weightBucket]++;
    if (font.isItalic) facets.shapes.italic++;
    if (font.isVariable) facets.shapes.variable++;
    facets.formats[c.format]++;
    facets.brands[c.brand]++;
    if (isFreeCommercialFont(font)) facets.freeCommercialCount++;
    if (isOnCloud(font)) facets.onCloudCount++;
    if (isSafeCommercialFont(font)) facets.licenses.safe_commercial++;
    if (font.licenseTier === "open_source") facets.licenses.open_source++;
    else if (font.licenseTier === "free_commercial") facets.licenses.free_commercial++;
    else if (font.licenseTier === "purchased") facets.licenses.purchased++;
    else if (font.licenseTier === "restricted") facets.licenses.restricted++;
    else if (font.licenseTier === "system") facets.licenses.system++;
    else facets.licenses.commercial_check++;
    const winDef = isWindowsDefaultFont(font);
    const macDef = isMacosDefaultFont(font);
    if (winDef || macDef) {
      facets.systemOs.any_default++;
      if (winDef) facets.systemOs.windows++;
      if (macDef) facets.systemOs.macos++;
      if (winDef && macDef) facets.systemOs.both_os++;
      if (isSafeCommercialFont(font)) facets.systemOs.os_commercial++;
    } else {
      facets.systemOs.non_default++;
    }
  }
  return facets;
}

export function matchesAutoFilters(
  font: FontRecord,
  filters: AutoFilterState
): boolean {
  const c = classifyFont(font);
  if (filters.script !== "all" && !c.scripts.includes(filters.script)) return false;
  if (filters.style === "none") {
    if (c.style !== null) return false;
  } else if (filters.style !== "all" && c.style !== filters.style) {
    return false;
  }
  if (filters.shape !== "all") {
    if (filters.shape === "italic") {
      if (!font.isItalic) return false;
    } else if (filters.shape === "variable") {
      if (!font.isVariable) return false;
    } else if (c.weightBucket !== filters.shape) {
      return false;
    }
  }
  if (filters.format !== "all" && c.format !== filters.format) return false;
  if (filters.brand !== "all" && c.brand !== filters.brand) return false;
  if (filters.cloud === "on_cloud" && !isOnCloud(font)) return false;
  if (filters.cloud === "local_only" && isOnCloud(font)) return false;
  if (filters.systemOs !== "all") {
    if (filters.systemOs === "any_default" && !isAnyOsDefaultFont(font)) return false;
    if (filters.systemOs === "os_commercial" && !isCommercialOsDefaultFont(font)) return false;
    if (filters.systemOs === "windows" && !isWindowsDefaultFont(font)) return false;
    if (filters.systemOs === "macos" && !isMacosDefaultFont(font)) return false;
    if (filters.systemOs === "both_os" && !isBothOsDefaultFont(font)) return false;
    if (filters.systemOs === "non_default" && isAnyOsDefaultFont(font)) return false;
  }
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
    filters.shape !== "all" ||
    filters.format !== "all" ||
    filters.brand !== "all" ||
    filters.license !== "all" ||
    filters.systemOs !== "all" ||
    filters.cloud !== "all"
  );
}
