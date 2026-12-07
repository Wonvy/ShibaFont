import type { FontRecord, LicenseTier } from "../types";
import { classifyFontBrand } from "./fontClassifier";

/** Must match Rust `db::LICENSE_SCOPES`. */
export const LICENSE_SCOPES = ["print", "web", "video", "app", "logo"] as const;

export const LICENSE_KIND_PRESETS = [
  "SIL OFL 1.1",
  "Apache 2.0",
  "MIT",
  "免费商用声明",
  "商业授权（EULA）",
  "个人免费 / 商用需授权",
  "系统自带（随系统授权）",
];

/** Days before expiry when a purchased license starts showing as "expiring". */
export const EXPIRY_WARN_DAYS = 30;

export type ExpiryState = "expired" | "soon" | null;

export function expiryState(expiresAt: string | null | undefined, now = Date.now()): ExpiryState {
  if (!expiresAt) return null;
  const ts = Date.parse(expiresAt);
  if (Number.isNaN(ts)) return null;
  // treat a bare date as end of that day
  const end = /^\d{4}-\d{2}-\d{2}$/.test(expiresAt.trim()) ? ts + 86_399_000 : ts;
  if (end < now) return "expired";
  if (end - now <= EXPIRY_WARN_DAYS * 86_400_000) return "soon";
  return null;
}

/** Foundries whose fonts are commercial unless explicitly known to be free. */
const COMMERCIAL_FOUNDRIES = new Set([
  "founder",
  "hanyi",
  "dynafont",
  "zaozi",
  "zihun",
  "ruizi",
  "arphic",
]);
/** Foundries whose fonts are normally open / free for commercial use. */
const FREE_FOUNDRIES = new Set(["source_noto", "alibaba", "zcool", "indie_free"]);

/** Known free-for-commercial fonts from otherwise commercial foundries. */
const KNOWN_FREE_EXCEPTIONS =
  /(方正(书宋|黑体|楷体|仿宋)(简体|_gbk)?$|fz(shusong|heiti|kaiti|fangsong)|fzsskbjw|fzhtjw|fzktjw|fzfsjw)/i;

const OPEN_LICENSE_TEXT = /(open font license|\bofl\b|apache license|licensed under the apache|mit license)/i;

export type ConflictKind =
  | "mixedTier"
  | "systemFontOpen"
  | "commercialFoundryFree"
  | "freeFoundryRestricted"
  | "openLicenseText"
  | "expired";

const FREE_TIERS = new Set<LicenseTier | string>(["open_source", "free_commercial"]);

/** Heuristic license conflicts for one family (members = all weights/files). */
export function detectConflicts(
  members: FontRecord[],
  tier: LicenseTier | string,
  brand: string,
  expiresAt: string | null
): ConflictKind[] {
  const out: ConflictKind[] = [];
  const tiers = new Set(members.map((m) => m.licenseTier || "commercial_check"));
  if (tiers.size > 1) out.push("mixedTier");

  const names = members
    .map((m) => `${m.familyZh || ""} ${m.displayName} ${m.postscriptName}`)
    .join(" ");
  const resolvedBrand = brand || (members[0] ? classifyFontBrand(members[0]) : "other");
  // OS-bundled proprietary fonts are licensed with the OS: suggest the dedicated "system" tier
  // when they are labelled open source, while allowing genuinely open-source OS-bundled fonts
  // (e.g. Cascadia Code, PT Sans, STIX Two, Noto).
  const isOpenSourceOsFont =
    members.length > 0 && members.every((m) => m.systemFont?.commercialPolicy === "open_source");
  const isSystemFont =
    !isOpenSourceOsFont &&
    (resolvedBrand === "system_cjk" ||
      members.some((m) => Boolean(m.systemFont)) ||
      (members.length > 0 && members.every((m) => m.sourceType === "system")));
  if (isSystemFont && tier === "open_source") out.push("systemFontOpen");
  if (
    !isSystemFont &&
    COMMERCIAL_FOUNDRIES.has(resolvedBrand) &&
    FREE_TIERS.has(tier) &&
    !KNOWN_FREE_EXCEPTIONS.test(names)
  ) {
    out.push("commercialFoundryFree");
  }
  if (FREE_FOUNDRIES.has(resolvedBrand) && tier === "restricted") {
    out.push("freeFoundryRestricted");
  }
  const copyright = members.map((m) => m.copyright || "").join(" ");
  if (
    !isSystemFont &&
    OPEN_LICENSE_TEXT.test(copyright) &&
    (tier === "restricted" || tier === "commercial_check")
  ) {
    out.push("openLicenseText");
  }
  if (tier === "purchased" && expiryState(expiresAt) === "expired") out.push("expired");
  return out;
}

export type AiConfidence = "high" | "medium" | "low";

const CONFIDENCE_RE = /·可信度(高|中|低)\]/;

/** AI notes are written as `[AI·品牌·可信度高] ...`; older notes carry no confidence. */
export function parseAiConfidence(note: string | null | undefined): AiConfidence | null {
  const m = note ? CONFIDENCE_RE.exec(note) : null;
  if (!m) return null;
  return m[1] === "高" ? "high" : m[1] === "中" ? "medium" : "low";
}

export const CONFIDENCE_LABEL: Record<AiConfidence, string> = {
  high: "高",
  medium: "中",
  low: "低",
};

/** Best-effort license type from a well-known license URL. */
export function guessLicenseKind(url: string): string | null {
  const u = url.trim().toLowerCase();
  if (!u) return null;
  if (/openfontlicense\.org|scripts\.sil\.org|\/ofl(\.txt|-1\.1)?\b|sil open font/.test(u)) return "SIL OFL 1.1";
  if (/apache\.org\/licenses|apache-2\.0/.test(u)) return "Apache 2.0";
  if (/opensource\.org\/licenses\/mit|\/mit(\.txt)?$/.test(u)) return "MIT";
  return null;
}
