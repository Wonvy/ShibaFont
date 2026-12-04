import type { FontRecord } from "../types";

export type ScriptCategory = "all" | "cjk" | "latin" | "symbol";
export type BuiltinStyleCategory = "sans" | "serif" | "script" | "mono" | "display";
/** Custom curator-defined styles are stored as `custom:<name>` (validated in Rust too). */
export type CustomStyleCategory = `custom:${string}`;
export type StyleValue = BuiltinStyleCategory | CustomStyleCategory;
export type StyleCategory = "all" | StyleValue;
export type WeightBucket = "all" | "light" | "regular" | "medium" | "bold";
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
  weight: WeightBucket;
  format: FormatFilter;
  brand: BrandCategory;
  italicOnly: boolean;
  variableOnly: boolean;
  license: LicenseFilter;
  cloud: CloudFilter;
}

export const DEFAULT_AUTO_FILTERS: AutoFilterState = {
  script: "all",
  style: "all",
  weight: "all",
  format: "all",
  brand: "all",
  italicOnly: false,
  variableOnly: false,
  license: "all",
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

export const STYLE_CATEGORIES: BuiltinStyleCategory[] = [
  "sans",
  "serif",
  "script",
  "display",
  "mono",
];

export const SCRIPT_CATEGORIES: Exclude<ScriptCategory, "all">[] = [
  "cjk",
  "latin",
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

export const STYLE_LABEL_KEYS: Record<BuiltinStyleCategory, string> = {
  sans: "filter.styleSans",
  serif: "filter.styleSerif",
  script: "filter.styleScript",
  display: "filter.styleDisplay",
  mono: "filter.styleMono",
};

export const SCRIPT_LABEL_KEYS: Record<Exclude<ScriptCategory, "all">, string> = {
  cjk: "filter.scriptCjk",
  latin: "filter.scriptLatin",
  symbol: "filter.scriptSymbol",
};

const BRAND_SET = new Set<string>(BRAND_CATEGORIES);
const STYLE_SET = new Set<string>(STYLE_CATEGORIES);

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
  return typeof value === "string" && (STYLE_SET.has(value) || isCustomStyle(value));
}

export function customStyleValue(name: string): CustomStyleCategory {
  return `${CUSTOM_STYLE_PREFIX}${normalizeCustomStyleName(name)}`;
}

export function customStyleName(value: string): string {
  return value.startsWith(CUSTOM_STYLE_PREFIX) ? value.slice(CUSTOM_STYLE_PREFIX.length) : value;
}

/** Human label for any style value (built-in → i18n key, custom → its own name). */
export function styleLabel(value: string, t: (key: string) => string): string {
  if (STYLE_SET.has(value)) return t(STYLE_LABEL_KEYS[value as BuiltinStyleCategory]);
  return customStyleName(value);
}
const SCRIPT_SET = new Set<string>(SCRIPT_CATEGORIES);

/** Must stay identical to Rust `db::font_family_match_key` so curator rows match registry families. */
export function getNormalizedFamilyKey(font: FontRecord): string {
  const preferred =
    (font.familyZh && font.familyZh.trim()) ||
    (font.familyEn && font.familyEn.trim()) ||
    font.displayName.trim();
  const norm = preferred.toLowerCase().replace(/[\s\-_.]+/g, "");
  return norm || font.displayName.trim().toLowerCase();
}

export interface FontClassification {
  script: Exclude<ScriptCategory, "all">;
  style: StyleValue;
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

  // 1. Script classification (prefer curated override when present)
  let script: Exclude<ScriptCategory, "all"> = "latin";
  if (font.scriptOverride && SCRIPT_SET.has(font.scriptOverride)) {
    script = font.scriptOverride as Exclude<ScriptCategory, "all">;
  } else if (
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

  // 2. Style classification (prefer curated override when present)
  let style: StyleValue = "sans";
  if (isValidStyleValue(font.styleOverride)) {
    style = font.styleOverride;
  } else if (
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

  const brand = classifyFontBrand(font);

  return { script, style, weightBucket, format, brand };
}

export interface FilterFacets {
  total: number;
  scripts: Record<Exclude<ScriptCategory, "all">, number>;
  styles: Record<BuiltinStyleCategory, number>;
  /** Counts for curator-defined `custom:*` styles present in the library. */
  customStyles: Record<string, number>;
  weights: Record<Exclude<WeightBucket, "all">, number>;
  formats: Record<Exclude<FormatFilter, "all">, number>;
  brands: Record<Exclude<BrandCategory, "all">, number>;
  italicCount: number;
  variableCount: number;
  freeCommercialCount: number;
  licenses: Record<Exclude<LicenseFilter, "all">, number>;
  onCloudCount: number;
}

/** Font is in the cloud: uploaded/synced from here, or a cloud/public-catalog entry. */
export function isOnCloud(font: FontRecord): boolean {
  return font.cloudSynced || font.sourceType === "cloud" || font.sourceType === "public";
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
    scripts: { cjk: 0, latin: 0, symbol: 0 },
    styles: { sans: 0, serif: 0, script: 0, mono: 0, display: 0 },
    customStyles: {},
    weights: { light: 0, regular: 0, medium: 0, bold: 0 },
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
    italicCount: 0,
    variableCount: 0,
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
    onCloudCount: 0,
  };

  for (const font of fonts) {
    const c = classifyFont(font);
    facets.scripts[c.script]++;
    if (isCustomStyle(c.style)) {
      facets.customStyles[c.style] = (facets.customStyles[c.style] || 0) + 1;
    } else {
      facets.styles[c.style]++;
    }
    facets.weights[c.weightBucket]++;
    facets.formats[c.format]++;
    facets.brands[c.brand]++;
    if (font.isItalic) facets.italicCount++;
    if (font.isVariable) facets.variableCount++;
    if (isFreeCommercialFont(font)) facets.freeCommercialCount++;
    if (isOnCloud(font)) facets.onCloudCount++;
    if (isSafeCommercialFont(font)) facets.licenses.safe_commercial++;
    if (font.licenseTier === "open_source") facets.licenses.open_source++;
    else if (font.licenseTier === "free_commercial") facets.licenses.free_commercial++;
    else if (font.licenseTier === "purchased") facets.licenses.purchased++;
    else if (font.licenseTier === "restricted") facets.licenses.restricted++;
    else if (font.licenseTier === "system") facets.licenses.system++;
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
  if (filters.brand !== "all" && c.brand !== filters.brand) return false;
  if (filters.italicOnly && !font.isItalic) return false;
  if (filters.variableOnly && !font.isVariable) return false;
  if (filters.cloud === "on_cloud" && !isOnCloud(font)) return false;
  if (filters.cloud === "local_only" && isOnCloud(font)) return false;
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
    filters.brand !== "all" ||
    filters.italicOnly ||
    filters.variableOnly ||
    filters.license !== "all" ||
    filters.cloud !== "all"
  );
}
