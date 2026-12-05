import type { AppSettings, FontRecord } from "../types";

export type SearchEngineId = "bing" | "baidu" | "google" | "duckduckgo" | "custom";

/** Built-in engines; `{q}` is replaced by the URL-encoded query. */
export const SEARCH_ENGINES: Array<{ id: Exclude<SearchEngineId, "custom">; labelKey: string; template: string }> = [
  { id: "bing", labelKey: "search.engineBing", template: "https://www.bing.com/search?q={q}" },
  { id: "baidu", labelKey: "search.engineBaidu", template: "https://www.baidu.com/s?wd={q}" },
  { id: "google", labelKey: "search.engineGoogle", template: "https://www.google.com/search?q={q}" },
  { id: "duckduckgo", labelKey: "search.engineDuckDuckGo", template: "https://duckduckgo.com/?q={q}" },
];

const DEFAULT_ENGINE = SEARCH_ENGINES[0];

/** A usable custom template: http(s) and contains `{q}`. */
export function isValidSearchTemplate(template: string | undefined | null): boolean {
  const s = (template || "").trim();
  return /^https?:\/\/\S+$/i.test(s) && s.includes("{q}");
}

/**
 * The engine actually used for a settings object. An unknown engine, or "custom"
 * without a valid template, falls back to Bing.
 */
export function resolveSearchEngine(
  settings: Pick<AppSettings, "searchEngine" | "searchUrlTemplate">
): { id: SearchEngineId; labelKey: string; template: string } {
  if (settings.searchEngine === "custom" && isValidSearchTemplate(settings.searchUrlTemplate)) {
    return {
      id: "custom",
      labelKey: "search.engineCustom",
      template: (settings.searchUrlTemplate || "").trim(),
    };
  }
  return SEARCH_ENGINES.find((e) => e.id === settings.searchEngine) || DEFAULT_ENGINE;
}

export function buildSearchUrl(
  settings: Pick<AppSettings, "searchEngine" | "searchUrlTemplate">,
  query: string
): string {
  return resolveSearchEngine(settings).template.split("{q}").join(encodeURIComponent(query));
}

export type FontSearchKind = "name" | "license";

/**
 * What to search for a font: its name ("name"), or its name plus licensing terms
 * ("license"), to check a license mark against the foundry's own statement.
 */
export function buildFontSearchQuery(font: FontRecord, kind: FontSearchKind, locale: string): string {
  const en = locale.startsWith("en");
  const zh = (font.familyZh || "").trim();
  const enName = (font.familyEn || "").trim();
  const display = font.displayName.trim();
  const name = en ? enName || display : zh || display || enName;
  if (kind === "license") {
    return en ? `"${name}" font license commercial use` : `${name} 字体 商用 授权`;
  }
  return en ? `"${name}" font` : `${name} 字体`;
}
