import type { FontRecord } from "../types";
import {
  BRAND_LABEL_KEYS,
  SCRIPT_LABEL_KEYS,
  classifyFont,
  isOnCloud,
  styleLabel,
} from "./fontClassifier";

const LICENSE_LABEL_KEYS: Record<string, string> = {
  open_source: "license.openSource",
  free_commercial: "license.freeCommercial",
  purchased: "license.purchased",
  commercial_check: "license.check",
  restricted: "license.restricted",
};

function cell(v: unknown): string {
  const s = v === null || v === undefined ? "" : String(v);
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

/** Downloads the given (already filtered) fonts as a UTF-8 CSV that opens cleanly in Excel. */
export function exportFontsCsv(
  fonts: FontRecord[],
  t: (key: string, vars?: Record<string, string | number>) => string,
  fileTag = "fonts"
): void {
  const header = [
    t("export.colName"),
    t("export.colFamilyEn"),
    t("export.colPostscript"),
    t("export.colWeight"),
    t("export.colLicense"),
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
        f.licenseNote || "",
        t(BRAND_LABEL_KEYS[c.brand]),
        styleLabel(c.style, t),
        t(SCRIPT_LABEL_KEYS[c.script]),
        isOnCloud(f) ? t("filter.cloudOn") : t("filter.cloudLocalOnly"),
        f.fileExt.toUpperCase(),
        f.filePath.startsWith("cloud://") ? "" : f.filePath,
        f.copyright || "",
      ]
        .map(cell)
        .join(",")
    );
  }
  const blob = new Blob(["﻿" + lines.join("\r\n")], { type: "text/csv;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `shibafont-${fileTag}-${new Date().toISOString().slice(0, 10)}.csv`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}
