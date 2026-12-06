import React, { useEffect, useState } from "react";
import { Check, Columns2, Layers, Trash2, X } from "lucide-react";
import type { FontRecord, TargetAppInfo } from "../types";
import {
  acquireFontFace,
  canUsePreviewSubset,
  getCachedFontFaceState,
  isCloudPreviewUnloaded,
  isPreviewUnloaded,
  type FontFaceAcquireHandle,
  type FontFaceLoadResult,
} from "../lib/fontLoader";
import { useI18n } from "../lib/i18n";
import { licenseHintKey } from "../lib/licenseHint";
import { resolveTargetAppDisplay, TargetAppIcon } from "./FontToolbar";

interface FontCompareDialogProps {
  open: boolean;
  fonts: FontRecord[];
  apiBaseUrl: string | null;
  previewText: string;
  targetApp?: TargetAppInfo;
  targetMode?: string;
  onChangePreviewText: (text: string) => void;
  onRemoveFont: (fontId: string) => void;
  onClearAll: () => void;
  onApplyFont: (font: FontRecord) => void;
  onClose: () => void;
}

type SurfaceTone = "theme" | "dark" | "light" | "paper";

const SURFACE_CLASSES: Record<SurfaceTone, string> = {
  theme: "bg-surface/70 text-foreground border-border/80",
  dark: "bg-[#0F1117] text-[#F4F6FA] border-[#262A36]",
  light: "bg-[#FFFFFF] text-[#14171F] border-[#E4E7EE]",
  paper: "bg-[#FBF7EE] text-[#2B2418] border-[#E7DEC8]",
};

export const FontCompareDialog: React.FC<FontCompareDialogProps> = ({
  open,
  fonts,
  apiBaseUrl,
  previewText,
  targetApp,
  targetMode,
  onChangePreviewText,
  onRemoveFont,
  onClearAll,
  onApplyFont,
  onClose,
}) => {
  const { t } = useI18n();
  const targetDisplay = resolveTargetAppDisplay(targetApp, targetMode);
  const [size, setSize] = useState(34);
  const [tracking, setTracking] = useState(0);
  const [lineHeight, setLineHeight] = useState(1.35);
  const [surface, setSurface] = useState<SurfaceTone>("theme");
  const [columns, setColumns] = useState<1 | 2>(1);
  const [loadedMap, setLoadedMap] = useState<Record<string, FontFaceLoadResult>>({});

  const sampleText =
    previewText.trim() || "山川湖海，排版之美 · Design Typography 0123456789";

  useEffect(() => {
    if (!open || fonts.length === 0) return;
    let active = true;
    const handles: FontFaceAcquireHandle[] = [];
    fonts.forEach((f) => {
      const mode = canUsePreviewSubset(f, sampleText) ? "preview" : "full";
      const handle = acquireFontFace(f, apiBaseUrl, { mode, dwellMs: 0 });
      handles.push(handle);
      handle.promise
        .then((res) => {
          if (active) {
            setLoadedMap((prev) =>
              prev[f.id]?.cssFamily === res.cssFamily &&
              prev[f.id]?.status === res.status &&
              prev[f.id]?.quality === res.quality
                ? prev
                : { ...prev, [f.id]: res }
            );
          }
        })
        .catch(() => {
          // ignore web/cloud fallback failure
        });
    });
    return () => {
      active = false;
      for (const h of handles) h.cancel();
    };
  }, [open, fonts, apiBaseUrl, sampleText]);

  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/65 backdrop-blur-sm p-4"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="w-full max-w-5xl max-h-[88vh] flex flex-col rounded-xl bg-popover border border-border shadow-2xl overflow-hidden animate-in fade-in zoom-in-95 duration-150">
        {/* Header */}
        <div className="px-5 py-3.5 border-b border-border flex items-center justify-between bg-card/70">
          <div className="flex items-center gap-2.5">
            <div className="w-8 h-8 rounded-lg bg-primary/15 text-primary flex items-center justify-center">
              <Columns2 className="w-4 h-4" />
            </div>
            <div>
              <h2 className="text-[14px] font-semibold text-foreground leading-tight">
                {t("compare.title")} ({fonts.length}/5)
              </h2>
              <p className="text-[12px] text-muted-foreground mt-0.5">
                {t("compare.subtitle")}
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2">
            <div className="flex items-center rounded-md border border-border bg-surface p-0.5">
              <button
                type="button"
                onClick={() => setColumns(1)}
                className={`px-2 py-0.5 text-[12px] rounded transition-colors ${
                  columns === 1
                    ? "bg-primary text-primary-foreground font-medium"
                    : "text-muted-foreground hover:text-foreground"
                }`}
              >
                1×
              </button>
              <button
                type="button"
                onClick={() => setColumns(2)}
                className={`px-2 py-0.5 text-[12px] rounded transition-colors ${
                  columns === 2
                    ? "bg-primary text-primary-foreground font-medium"
                    : "text-muted-foreground hover:text-foreground"
                }`}
              >
                2×
              </button>
            </div>

            {fonts.length > 0 && (
              <button
                type="button"
                onClick={onClearAll}
                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md text-[12px] text-muted-foreground hover:text-destructive hover:bg-destructive/10 transition-colors"
              >
                <Trash2 className="w-3.5 h-3.5" />
                {t("compare.clear")}
              </button>
            )}

            <button
              type="button"
              onClick={onClose}
              className="p-1.5 rounded-md text-muted-foreground hover:text-foreground hover:bg-accent transition-colors"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Shared specimen controls */}
        <div className="px-5 py-2.5 border-b border-border/80 bg-surface/50 flex flex-wrap items-center gap-3">
          <div className="flex-1 min-w-[240px]">
            <input
              type="text"
              value={previewText}
              onChange={(e) => onChangePreviewText(e.target.value)}
              placeholder={t("compare.sample")}
              className="w-full h-8 px-2.5 rounded-md bg-background border border-border text-[12px] text-foreground focus:outline-none focus:ring-1 focus:ring-primary"
            />
          </div>

          <div className="flex items-center gap-1.5 text-[12px] text-muted-foreground">
            <span>{t("compare.size")}</span>
            <input
              type="range"
              min={16}
              max={96}
              value={size}
              onChange={(e) => setSize(Number(e.target.value))}
              className="w-20 accent-primary"
            />
            <span className="w-8 text-right font-mono">{size}</span>
          </div>

          <div className="flex items-center gap-1.5 text-[12px] text-muted-foreground">
            <span>{t("compare.tracking")}</span>
            <input
              type="range"
              min={-2}
              max={12}
              step={0.5}
              value={tracking}
              onChange={(e) => setTracking(Number(e.target.value))}
              className="w-16 accent-primary"
            />
            <span className="w-8 text-right font-mono">{tracking}</span>
          </div>

          <div className="flex items-center gap-1.5 text-[12px] text-muted-foreground">
            <span>{t("compare.lineHeight")}</span>
            <input
              type="range"
              min={1.0}
              max={2.2}
              step={0.05}
              value={lineHeight}
              onChange={(e) => setLineHeight(Number(e.target.value))}
              className="w-16 accent-primary"
            />
            <span className="w-8 text-right font-mono">{lineHeight.toFixed(2)}</span>
          </div>

          <div className="flex items-center gap-1.5 text-[12px] text-muted-foreground">
            <span>{t("compare.bg")}</span>
            <div className="flex items-center gap-1">
              {(
                [
                  { id: "theme", color: "bg-card border-border" },
                  { id: "dark", color: "bg-[#0F1117] border-[#262A36]" },
                  { id: "light", color: "bg-white border-zinc-300" },
                  { id: "paper", color: "bg-[#FBF7EE] border-[#D9CEB4]" },
                ] as const
              ).map((sw) => (
                <button
                  key={sw.id}
                  type="button"
                  onClick={() => setSurface(sw.id)}
                  title={sw.id}
                  className={`w-4 h-4 rounded-full border ${sw.color} ${
                    surface === sw.id ? "ring-2 ring-primary ring-offset-1 ring-offset-popover" : ""
                  }`}
                />
              ))}
            </div>
          </div>
        </div>

        {/* Comparison list */}
        <div className="flex-1 overflow-y-auto p-4">
          {fonts.length === 0 ? (
            <div className="h-56 flex flex-col items-center justify-center text-center text-muted-foreground">
              <Layers className="w-8 h-8 mb-2.5 opacity-40" />
              <div className="text-[13px] font-medium text-foreground">
                {t("compare.empty")}
              </div>
              <div className="text-[12px] mt-1">{t("compare.addHint")}</div>
            </div>
          ) : (
            <div
              className={`grid gap-3 ${
                columns === 2 ? "grid-cols-1 md:grid-cols-2" : "grid-cols-1"
              }`}
            >
              {fonts.map((font) => {
                const faceState = loadedMap[font.id] || getCachedFontFaceState(font);
                const fontFamily = faceState.cssFamily;
                const cloudUnloaded = isCloudPreviewUnloaded(font, faceState.status);
                const previewUnloaded = isPreviewUnloaded(font, faceState.status);
                const licenseLabel =
                  font.licenseTier === "open_source"
                    ? t("license.openSource")
                    : font.licenseTier === "free_commercial"
                      ? t("license.freeCommercial")
                      : font.licenseTier === "purchased"
                        ? t("license.purchased")
                        : font.licenseTier === "restricted"
                          ? t("license.restricted")
                          : font.licenseTier === "system"
                            ? t("license.system")
                            : null;

                return (
                  <div
                    key={font.id}
                    className={`rounded-xl border p-4 transition-all duration-200 ${SURFACE_CLASSES[surface]} ${
                      previewUnloaded ? "grayscale opacity-60" : ""
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2 pb-2.5 mb-2.5 border-b border-current/10">
                      <div className="min-w-0 flex items-center gap-2 flex-wrap">
                        <span className="text-[13px] font-semibold truncate">
                          {font.displayName}
                        </span>
                        <span className="text-[12px] px-1.5 py-0.5 rounded bg-current/10 opacity-75">
                          {font.subfamily} · {font.weightClass} · {font.fileExt.toUpperCase()}
                        </span>
                        {cloudUnloaded && (
                          <span className="text-[12px] px-1.5 py-0.5 rounded bg-current/10 opacity-60">
                            {faceState.status === "loading"
                              ? t("card.cloudLoading")
                              : t("card.cloudUnloaded")}
                          </span>
                        )}
                        {licenseLabel && (
                          <span
                            title={t(licenseHintKey(font.licenseTier))}
                            className={`text-[12px] px-1.5 py-0.5 rounded font-medium ${
                              font.licenseTier === "open_source" ||
                              font.licenseTier === "free_commercial"
                                ? "bg-emerald-500/15 text-emerald-500"
                                : font.licenseTier === "purchased"
                                  ? "bg-sky-500/15 text-sky-500"
                                  : font.licenseTier === "system"
                                    ? "bg-teal-500/15 text-teal-600 dark:text-teal-400"
                                    : "bg-muted/70 text-muted-foreground"
                            }`}
                          >
                            {licenseLabel}
                          </span>
                        )}
                      </div>

                      <div className="flex items-center gap-1.5 shrink-0">
                        <button
                          type="button"
                          onClick={() => onApplyFont(font)}
                          className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md bg-primary text-primary-foreground text-[12px] font-medium hover:bg-primary/90 transition-colors"
                        >
                          {targetDisplay.isKnown ? (
                            <TargetAppIcon kind={targetDisplay.kind} className="h-3.5 w-3.5" />
                          ) : (
                            <Check className="w-3 h-3" />
                          )}
                          <span>
                            {targetDisplay.isKnown
                              ? t("detail.applyToApp", { app: targetDisplay.label })
                              : t("compare.apply")}
                          </span>
                        </button>
                        <button
                          type="button"
                          onClick={() => onRemoveFont(font.id)}
                          title={t("compare.remove")}
                          className="p-1 rounded-md opacity-70 hover:opacity-100 hover:bg-current/10 transition-colors"
                        >
                          <X className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </div>

                    <div
                      className={`break-words select-text transition-opacity duration-200 ${
                        previewUnloaded ? "opacity-45" : ""
                      }`}
                      style={{
                        fontFamily,
                        fontSize: `${size}px`,
                        letterSpacing: `${tracking}px`,
                        lineHeight,
                      }}
                    >
                      {sampleText}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
