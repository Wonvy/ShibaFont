const KNOWN_TIERS = new Set([
  "open_source",
  "free_commercial",
  "purchased",
  "system",
  "commercial_check",
  "restricted",
]);

/**
 * i18n key of the plain-language explanation of a license tier: what it allows and
 * what still needs checking. Unknown tiers read as "needs checking".
 */
export function licenseHintKey(tier: string | null | undefined): string {
  return `licenseHint.${tier && KNOWN_TIERS.has(tier) ? tier : "commercial_check"}`;
}
