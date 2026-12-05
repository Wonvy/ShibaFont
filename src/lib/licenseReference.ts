import type { FontRecord, LicenseRefSummary } from "../types";

/**
 * Public-catalog fonts whose authors forbid embedding or redistribution: ShibaFont
 * shows them but hands out no file. The owner's own cloud (source "cloud") is never limited.
 */
export function isPublicDownloadBlocked(font: FontRecord): boolean {
  return font.sourceType === "public" && Boolean(font.licenseRef?.downloadBlocked);
}

/** i18n key for why the file is withheld. */
export function blockReasonKey(ref: Pick<LicenseRefSummary, "blockedBy">): string {
  const by = ref.blockedBy || [];
  const embed = by.includes("embed");
  const redist = by.includes("redistribute");
  if (embed && redist) return "ref.reason.both";
  if (redist) return "ref.reason.redistribute";
  return "ref.reason.embed";
}

/** Order and i18n keys of the 17 maoken use columns (matches `useOrder` in the data). */
export const REFERENCE_USE_KEYS = [
  "poster",
  "packaging",
  "brochure",
  "office",
  "printAd",
  "outdoorAd",
  "merchandise",
  "filmWork",
  "filmAd",
  "webAd",
  "website",
  "eshop",
  "selfMedia",
  "vi",
  "trademark",
  "publication",
  "embedded",
] as const;

export type UseCode = "Y" | "N" | "?" | "-";

export function useCodeAt(uses: string, useOrder: string[], key: string): UseCode {
  const idx = useOrder.indexOf(key);
  const ch = idx >= 0 ? uses.charAt(idx) : "";
  return ch === "Y" || ch === "N" || ch === "-" ? ch : "?";
}
