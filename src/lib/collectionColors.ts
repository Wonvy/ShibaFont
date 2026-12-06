export interface CollectionColorPreset {
  id: string;
  hex: string;
}

/** Curated collection color swatches that stay crisp on dark, light, and paper themes. */
export const COLLECTION_COLOR_PRESETS: CollectionColorPreset[] = [
  { id: "amber", hex: "#f59e0b" },
  { id: "rose", hex: "#f43f5e" },
  { id: "orange", hex: "#f97316" },
  { id: "emerald", hex: "#10b981" },
  { id: "teal", hex: "#14b8a6" },
  { id: "sky", hex: "#0ea5e9" },
  { id: "indigo", hex: "#6366f1" },
  { id: "violet", hex: "#a855f7" },
];

const SAFE_HEX_RE = /^#[0-9a-fA-F]{6}$/;

/** Returns a safe 6-digit hex color or null when unset/invalid. */
export function normalizeCollectionColor(color: string | null | undefined): string | null {
  if (!color) return null;
  const clean = color.trim();
  return SAFE_HEX_RE.test(clean) ? clean : null;
}
