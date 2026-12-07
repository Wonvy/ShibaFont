import type { FontRecord } from "../types";
import {
  BRAND_LABEL_KEYS,
  classifyFont,
  formatScriptsLabel,
  formatSystemOsBadge,
  isOnCloud,
  styleLabel,
} from "./fontClassifier";

const LICENSE_LABEL_KEYS: Record<string, string> = {
  open_source: "license.openSource",
  free_commercial: "license.freeCommercial",
  purchased: "license.purchased",
  system: "license.system",
  commercial_check: "license.check",
  restricted: "license.restricted",
};

function cell(v: unknown): string {
  const s = v === null || v === undefined ? "" : String(v);
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export function exportFileName(tag = "fonts"): string {
  return `shibafont-${tag}-${new Date().toISOString().slice(0, 10)}.csv`;
}

/** Builds a UTF-8 (BOM) CSV of the given fonts that opens cleanly in Excel. */
export function buildFontsCsv(
  fonts: FontRecord[],
  t: (key: string, vars?: Record<string, string | number>) => string
): string {
  const header = [
    t("export.colName"),
    t("export.colFamilyEn"),
    t("export.colPostscript"),
    t("export.colWeight"),
    t("export.colLicense"),
    t("export.colSystemOs"),
    t("export.colLicenseNote"),
    t("export.colBrand"),
    t("export.colStyle"),
    t("export.colScript"),
    t("export.colCloud"),
    t("export.colFormat"),
    t("export.colPath"),
    t("export.colCopyright"),
  ];
  const lines = [header.map(cell).join(",")];
  for (const f of fonts) {
    const c = classifyFont(f);
    lines.push(
      [
        f.displayName,
        f.familyEn,
        f.postscriptName,
        f.weightClass,
        t(LICENSE_LABEL_KEYS[f.licenseTier] || "license.check"),
        formatSystemOsBadge(f) || "",
        f.licenseNote || "",
        t(BRAND_LABEL_KEYS[c.brand]),
        styleLabel(c.style, t),
        formatScriptsLabel(c.scripts, t),
        isOnCloud(f) ? t("filter.cloudOn") : t("filter.cloudLocalOnly"),
        f.fileExt.toUpperCase(),
        f.filePath.startsWith("cloud://") ? "" : f.filePath,
        f.copyright || "",
      ]
        .map(cell)
        .join(",")
    );
  }
  return "\uFEFF" + lines.join("\r\n");
}

/** Browser fallback (web preview): triggers a download. */
export function downloadCsv(fileName: string, csv: string): void {
  const blob = new Blob([csv], { type: "text/csv;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = fileName;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}
