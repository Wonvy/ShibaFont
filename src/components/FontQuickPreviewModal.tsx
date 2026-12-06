import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Copy,
  FolderOpen,
  Loader2,
  PanelRightOpen,
  Power,
  RotateCcw,
  ShieldCheck,
  Star,
  Tag,
  X,
} from "lucide-react";
import type {
  FontCollection,
  FontInternalInfo,
  FontRecord,
  LicenseTier,
  TargetAppInfo,
} from "../types";
import {
  BRAND_LABEL_KEYS,
  classifyFont,
  formatScriptsLabel,
  styleLabel,
} from "../lib/fontClassifier";
import { normalizeCollectionColor } from "../lib/collectionColors";
import {
  acquireFontFace,
  getCachedFontFaceState,
  isCloudFont,
  isPreviewUnloaded,
  type FontFaceLoadResult,
} from "../lib/fontLoader";
import { inspectFontInternals, revealInExplorer } from "../lib/tauri";
import { useI18n } from "../lib/i18n";
import { licenseHintKey } from "../lib/licenseHint";
import { cn } from "../lib/utils";
import { Button } from "./ui/button";
import { LicenseReferenceCard } from "./LicenseReferenceCard";
import { resolveTargetAppDisplay, TargetAppIcon } from "./FontToolbar";

type SpecimenMode = "bilingual" | "zh" | "en";

interface FontQuickPreviewModalProps {
  font: FontRecord | null;
  fonts?: FontRecord[];
  onSelectPreviewFont?: (font: FontRecord) => void;
  onClose: () => void;
  previewText: string;
  apiBaseUrl: string | null;
  collections: FontCollection[];
  onApply?: (font: FontRecord) => void;
  targetApp?: TargetAppInfo;
  targetMode?: string;
  onToggleActivate?: (font: FontRecord) => void;
  onToggleFavorite?: (font: FontRecord) => void;
  onOpenDetail?: (font: FontRecord) => void;
  onCopyText?: (label: string, text: string) => void;
  onNotify?: (msg: string) => void;
}

const EXIT_MS = 140;

const WATERFALL_SIZES = [12, 14, 18, 24, 34, 48];
const CJK_STROKE_CHARS = ["永", "龙", "国", "艺", "墨", "骨", "韵", "繁"];
const LATIN_UPPER = "ABCDEFGHIJKLMNOPQRSTUVWXYZ";
const LATIN_LOWER = "abcdefghijklmnopqrstuvwxyz";
const DIGITS_SYMBOLS = "0123456789  !@#$%&*()—…「」《》·¥€£";

function formatBytes(bytes: number): string {
  if (bytes <= 0) return "—";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function hasCjkScript(font: FontRecord): boolean {
  const scripts = font.detectedScripts || [];
  if (scripts.some((s) => ["hans", "hant", "cjk", "jp", "kr", "zh"].includes(s.toLowerCase()))) {
    return true;
  }
  if (font.familyZh && /[\u4e00-\u9fff]/.test(font.familyZh)) return true;
  if (/[\u4e00-\u9fff]/.test(font.displayName)) return true;
  return false;
}

function getLicenseBadgeMeta(tier: string): {
  key: string;
  className: string;
  safe: boolean;
} {
  switch (tier as LicenseTier) {
    case "open_source":
      return {
        key: "license.openSource",
        className: "bg-emerald-500/15 text-emerald-600 dark:text-emerald-400",
        safe: true,
      };
    case "free_commercial":
      return {
        key: "license.freeCommercial",
        className: "bg-emerald-500/15 text-emerald-600 dark:text-emerald-400",
        safe: true,
      };
    case "purchased":
      return {
        key: "license.purchased",
        className: "bg-sky-500/15 text-sky-600 dark:text-sky-400",
        safe: true,
      };
    case "system":
      return {
        key: "license.system",
        className: "bg-surface text-muted-foreground",
        safe: false,
      };
    case "restricted":
      return {
        key: "license.restricted",
        className: "bg-rose-500/15 text-rose-600 dark:text-rose-400",
        safe: false,
      };
    default:
      return {
        key: "license.commercialCheck",
        className: "bg-amber-500/15 text-amber-600 dark:text-amber-400",
        safe: false,
      };
  }
}

export const FontQuickPreviewModal: React.FC<FontQuickPreviewModalProps> = ({
  font,
  fonts = [],
  onSelectPreviewFont,
  onClose,
  previewText,
  apiBaseUrl,
  collections,
  onApply,
  targetApp,
  targetMode,
  onToggleActivate,
  onToggleFavorite,
  onOpenDetail,
  onCopyText,
  onNotify,
}) => {
  const { t, locale } = useI18n();
  const [customText, setCustomText] = useState("");
  const [specimenMode, setSpecimenMode] = useState<SpecimenMode>("bilingual");
  const [axisValues, setAxisValues] = useState<Record<string, number>>({});
  const [internalInfo, setInternalInfo] = useState<FontInternalInfo | null>(null);
  const [loadingInternals, setLoadingInternals] = useState(false);
  const [faceEntry, setFaceEntry] = useState<{
    fontId: string;
    state: FontFaceLoadResult;
  }>({
    fontId: "",
    state: { cssFamily: "sans-serif", status: "idle", quality: "none" },
  });

  const bodyRef = useRef<HTMLDivElement | null>(null);
  const lastFontRef = useRef<FontRecord | null>(null);
  if (font) lastFontRef.current = font;

  const [mounted, setMounted] = useState(Boolean(font));
  const [open, setOpen] = useState(false);

  useEffect(() => {
    if (font) {
      setMounted(true);
      let raf2 = 0;
      const raf1 = requestAnimationFrame(() => {
        raf2 = requestAnimationFrame(() => setOpen(true));
      });
      return () => {
        cancelAnimationFrame(raf1);
        cancelAnimationFrame(raf2);
      };
    }
    setOpen(false);
    const timer = window.setTimeout(() => setMounted(false), EXIT_MS);
    return () => window.clearTimeout(timer);
  }, [Boolean(font)]);

  const activeFont = font || lastFontRef.current;

  const currentIdx = useMemo(() => {
    if (!activeFont || fonts.length === 0) return -1;
    return fonts.findIndex((f) => f.id === activeFont.id);
  }, [activeFont, fonts]);

  const canNavPrev = currentIdx > 0 && Boolean(onSelectPreviewFont);
  const canNavNext =
    currentIdx >= 0 && currentIdx < fonts.length - 1 && Boolean(onSelectPreviewFont);

  // Sync default specimen mode and variable axes when switching font
  useEffect(() => {
    if (!font) return;
    setSpecimenMode(hasCjkScript(font) ? "bilingual" : "en");
    const initAxes: Record<string, number> = {};
    for (const ax of font.variableAxes || []) {
      initAxes[ax.tag] = ax.defaultValue;
    }
    setAxisValues(initAxes);
    if (bodyRef.current) {
      bodyRef.current.scrollTop = 0;
    }
  }, [font?.id]);

  // Reset custom text when modal opens fresh
  useEffect(() => {
    if (!font) {
      setCustomText("");
    }
  }, [Boolean(font)]);

  // Load full font face for accurate editorial & charset rendering
  useEffect(() => {
    if (!font) return;
    const cachedFull = getCachedFontFaceState(font, "full");
    if (cachedFull.status === "loaded") {
      setFaceEntry({ fontId: font.id, state: cachedFull });
      return;
    }
    const cachedPreview = getCachedFontFaceState(font, "preview");
    const initialState: FontFaceLoadResult =
      cachedPreview.status === "loaded"
        ? cachedPreview
        : { ...cachedFull, status: "loading" };
    setFaceEntry({ fontId: font.id, state: initialState });

    let cancelled = false;
    const handle = acquireFontFace(font, apiBaseUrl, {
      mode: "full",
      dwellMs: 0,
    });
    handle.promise.then((res) => {
      if (!cancelled) {
        setFaceEntry({ fontId: font.id, state: res });
      }
    });
    return () => {
      cancelled = true;
      handle.cancel();
    };
  }, [font, apiBaseUrl]);

  // Fetch local font internals asynchronously (glyph count, UPM, OpenType features, designer)
  useEffect(() => {
    if (!font) {
      setInternalInfo(null);
      setLoadingInternals(false);
      return;
    }
    const isRemote =
      font.filePath.startsWith("blob:") ||
      font.filePath.startsWith("cloud://") ||
      font.filePath.startsWith("public://");
    if (isRemote) {
      setInternalInfo(null);
      setLoadingInternals(false);
      return;
    }
    let cancelled = false;
    setInternalInfo(null);
    setLoadingInternals(true);
    inspectFontInternals(font.id)
      .then((info) => {
        if (!cancelled) {
          setInternalInfo(info);
          if (info.axes.length > 0) {
            setAxisValues((prev) => {
              const next = { ...prev };
              for (const ax of info.axes) {
                if (next[ax.tag] === undefined) next[ax.tag] = ax.defaultValue;
              }
              return next;
            });
          }
        }
      })
      .catch(() => {
        if (!cancelled) setInternalInfo(null);
      })
      .finally(() => {
        if (!cancelled) setLoadingInternals(false);
      });
    return () => {
      cancelled = true;
    };
  }, [font?.id, font?.filePath]);

  // Capture-phase keyboard handler: Space or Escape closes; Left/Right steps fonts
  useEffect(() => {
    if (!font) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.isComposing) return;
      const target = e.target as HTMLElement | null;
      const tag = target?.tagName;
      const isEditing =
        tag === "INPUT" ||
        tag === "TEXTAREA" ||
        tag === "SELECT" ||
        Boolean(target?.isContentEditable);

      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        onClose();
        return;
      }

      if (isEditing) return;

      if (
        (e.code === "Space" || e.key === " ") &&
        !e.repeat &&
        !e.ctrlKey &&
        !e.metaKey &&
        !e.altKey
      ) {
        e.preventDefault();
        e.stopPropagation();
        onClose();
        return;
      }

      if (e.key === "ArrowLeft" && canNavPrev && onSelectPreviewFont) {
        e.preventDefault();
        e.stopPropagation();
        onSelectPreviewFont(fonts[currentIdx - 1]);
      } else if (e.key === "ArrowRight" && canNavNext && onSelectPreviewFont) {
        e.preventDefault();
        e.stopPropagation();
        onSelectPreviewFont(fonts[currentIdx + 1]);
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [font, onClose, canNavPrev, canNavNext, onSelectPreviewFont, fonts, currentIdx]);

  if (!mounted || !activeFont) return null;
  const f = activeFont;

  const faceState: FontFaceLoadResult =
    faceEntry.fontId === f.id
      ? faceEntry.state
      : getCachedFontFaceState(f, "full");
  const cssFamily = faceState.cssFamily;
  const previewUnloaded = isPreviewUnloaded(f, faceState.status);
  const isLoadingFace = faceState.status === "loading" || faceState.status === "idle";

  const activeAxes =
    internalInfo && internalInfo.axes.length > 0
      ? internalInfo.axes
      : f.variableAxes || [];
  const variationCss =
    activeAxes.length > 0
      ? activeAxes
          .map((ax) => `"${ax.tag}" ${axisValues[ax.tag] ?? ax.defaultValue}`)
          .join(", ")
      : undefined;

  const titleName = locale.startsWith("en")
    ? f.familyEn || f.displayName
    : f.displayName;
  const secondaryName = locale.startsWith("en")
    ? f.familyZh && f.familyZh !== titleName
      ? f.familyZh
      : null
    : f.familyEn && f.familyEn !== titleName
      ? f.familyEn
      : null;

  const heroSpecimen =
    customText.trim() || previewText.trim() || titleName;

  const fontStyleObj: React.CSSProperties = {
    fontFamily: cssFamily,
    fontStyle: f.isItalic ? "italic" : "normal",
    fontVariationSettings: variationCss,
  };

  const classification = classifyFont(f);
  const licBadge = getLicenseBadgeMeta(f.licenseTier);
  const licHint = licenseHintKey(f.licenseTier);
  const fontCollections = collections.filter((c) => f.collectionIds.includes(c.id));

  const isLocalFile =
    Boolean(f.filePath) &&
    !f.filePath.startsWith("blob:") &&
    !f.filePath.startsWith("cloud://") &&
    !f.filePath.startsWith("public://");

  const sourceLabel =
    f.sourceType === "system"
      ? t("quickPreview.sourceSystem")
      : f.sourceType === "public"
        ? t("quickPreview.sourcePublic")
        : f.sourceType === "cloud" || isCloudFont(f)
          ? t("quickPreview.sourceCloud")
          : t("quickPreview.sourceFolder");

  const findInternalName = (keywords: string[]): string | null => {
    if (!internalInfo?.names) return null;
    for (const kw of keywords) {
      const hit = internalInfo.names.find(
        (n) => n.label.toLowerCase().includes(kw) && n.value.trim()
      );
      if (hit) return hit.value.trim();
    }
    return null;
  };

  const designer = findInternalName(["designer"]);
  const manufacturer = findInternalName(["manufacturer", "foundry"]);
  const versionStr = f.version || findInternalName(["version"]);
  const copyrightStr = f.copyright || findInternalName(["copyright"]);

  const targetDisplay = resolveTargetAppDisplay(targetApp, targetMode);

  const showZhEditorial = specimenMode === "bilingual" || specimenMode === "zh";
  const showEnEditorial = specimenMode === "bilingual" || specimenMode === "en";

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={titleName}
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
      style={{
        opacity: open ? 1 : 0,
        transition: open ? "opacity 170ms ease-out" : `opacity ${EXIT_MS}ms ease-in`,
      }}
      className={cn(
        "fixed inset-0 z-[75] flex items-center justify-center bg-black/55 p-4 backdrop-blur-[3px]",
        !open && "pointer-events-none"
      )}
    >
      <div
        onMouseDown={(e) => e.stopPropagation()}
        style={{
          opacity: open ? 1 : 0,
          transform: open
            ? "scale(1) translateY(0px)"
            : "scale(0.96) translateY(8px)",
          transition: open
            ? "transform 200ms cubic-bezier(0.16, 1, 0.3, 1), opacity 160ms ease-out"
            : `transform ${EXIT_MS}ms ease-in, opacity ${EXIT_MS}ms ease-in`,
        }}
        className="flex max-h-[88vh] w-[calc(100vw-32px)] max-w-5xl flex-col overflow-hidden rounded-2xl border border-border bg-popover text-popover-foreground shadow-popover-soft will-change-transform"
      >
        {/* Header */}
        <div className="flex shrink-0 items-center justify-between gap-3 border-b border-border/80 bg-surface/65 px-5 py-3.5">
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2">
              <span className="inline-flex items-center rounded-md bg-primary/15 px-2 py-0.5 text-[11px] font-semibold tracking-wide text-primary">
                {t("quickPreview.badge")}
              </span>
              <h2 className="truncate text-base font-semibold tracking-tight text-foreground">
                {titleName}
              </h2>
              {secondaryName && (
                <span className="truncate text-xs text-muted-foreground">
                  {secondaryName}
                </span>
              )}
              {isLoadingFace && (
                <span className="inline-flex items-center gap-1 text-[11px] text-muted-foreground">
                  <Loader2 className="h-3 w-3 animate-spin text-primary" />
                  <span>{t("quickPreview.loadingFace")}</span>
                </span>
              )}
            </div>
            <div className="mt-1 flex flex-wrap items-center gap-1.5 text-[11.5px] text-muted-foreground">
              <span className="rounded bg-background/80 px-1.5 py-0.5 font-medium text-foreground/85">
                {f.subfamily || "Regular"}
              </span>
              <span className="rounded bg-background/80 px-1.5 py-0.5 font-mono">
                W{f.weightClass}
              </span>
              {f.isItalic && (
                <span className="rounded bg-background/80 px-1.5 py-0.5 italic">
                  Italic
                </span>
              )}
              {(f.isVariable || internalInfo?.isVariable) && (
                <span className="rounded bg-primary/12 px-1.5 py-0.5 font-mono font-semibold text-primary">
                  VF
                </span>
              )}
              <span className="rounded bg-background/80 px-1.5 py-0.5 font-mono uppercase">
                {f.fileExt || "FONT"}
              </span>
              {f.fileSize > 0 && (
                <span className="font-mono">{formatBytes(f.fileSize)}</span>
              )}
              <span className="opacity-45">·</span>
              <span>{sourceLabel}</span>
              {(f.isInstalled || f.isActivated) && (
                <span className="inline-flex items-center gap-1 rounded bg-emerald-500/12 px-1.5 py-0.5 text-emerald-600 dark:text-emerald-400">
                  <CheckCircle2 className="h-3 w-3" />
                  <span>{f.isInstalled ? t("status.installed") : t("status.activated")}</span>
                </span>
              )}
            </div>
          </div>

          <div className="flex shrink-0 items-center gap-1.5">
            {onApply && (
              <Button
                size="sm"
                className="h-7 gap-1.5 px-2.5 text-xs"
                onClick={() => onApply(f)}
              >
                <TargetAppIcon kind={targetDisplay.kind} className="h-3.5 w-3.5" />
                <span>{targetDisplay.label}</span>
              </Button>
            )}
            {onToggleActivate && !f.isInstalled && (
              <Button
                size="sm"
                variant={f.isActivated ? "secondary" : "outline"}
                className="h-7 gap-1 px-2 text-xs"
                onClick={() => onToggleActivate(f)}
                title={f.isActivated ? t("action.deactivate") : t("action.activate")}
              >
                <Power className={cn("h-3.5 w-3.5", f.isActivated && "text-emerald-500")} />
                <span className="hidden sm:inline">
                  {f.isActivated ? t("action.deactivate") : t("action.activate")}
                </span>
              </Button>
            )}
            {onToggleFavorite && (
              <Button
                size="sm"
                variant="ghost"
                className="h-7 w-7 p-0"
                onClick={() => onToggleFavorite(f)}
                title={f.isFavorite ? t("action.unfavorite") : t("action.favorite")}
              >
                <Star
                  className={cn(
                    "h-3.5 w-3.5",
                    f.isFavorite
                      ? "fill-amber-400 text-amber-400"
                      : "text-muted-foreground"
                  )}
                />
              </Button>
            )}
            {onOpenDetail && (
              <Button
                size="sm"
                variant="ghost"
                className="h-7 w-7 p-0"
                onClick={() => {
                  onOpenDetail(f);
                  onClose();
                }}
                title={t("quickPreview.openInspector")}
              >
                <PanelRightOpen className="h-3.5 w-3.5 text-muted-foreground" />
              </Button>
            )}
            <Button
              size="sm"
              variant="ghost"
              className="h-7 w-7 p-0"
              onClick={onClose}
              title={t("quickPreview.closeHint")}
            >
              <X className="h-4 w-4 text-muted-foreground" />
            </Button>
          </div>
        </div>

        {/* Main 2-column content */}
        <div
          ref={bodyRef}
          className="grid flex-1 grid-cols-1 gap-5 overflow-y-auto p-5 lg:grid-cols-[minmax(0,1fr)_310px]"
        >
          {/* Left Column: Typography Specimens */}
          <div className="min-w-0 space-y-4">
            {/* Hero Display Specimen */}
            <div className="rounded-xl border border-border/70 bg-card/75 p-4 space-y-3">
              <div className="flex flex-wrap items-center gap-2">
                <input
                  value={customText}
                  onChange={(e) => setCustomText(e.target.value)}
                  placeholder={previewText.trim() || t("quickPreview.specimenPlaceholder")}
                  className="h-7 min-w-[180px] flex-1 rounded-lg border border-border/70 bg-background/80 px-2.5 text-xs text-foreground placeholder:text-muted-foreground/70 focus:border-primary/60 focus:outline-none focus:ring-2 focus:ring-primary/20"
                />
                {customText && (
                  <button
                    type="button"
                    onClick={() => setCustomText("")}
                    className="inline-flex h-7 items-center gap-1 rounded-lg bg-surface px-2 text-[11.5px] text-muted-foreground hover:text-foreground transition-colors"
                  >
                    <RotateCcw className="h-3 w-3" />
                    <span>{t("quickPreview.resetText")}</span>
                  </button>
                )}
                <div className="inline-flex rounded-lg bg-surface p-0.5 text-[11.5px]">
                  {(["bilingual", "zh", "en"] as SpecimenMode[]).map((mode) => (
                    <button
                      key={mode}
                      type="button"
                      onClick={() => setSpecimenMode(mode)}
                      className={cn(
                        "rounded-md px-2 py-0.5 transition-colors",
                        specimenMode === mode
                          ? "bg-background font-medium text-foreground shadow-sm"
                          : "text-muted-foreground hover:text-foreground"
                      )}
                    >
                      {mode === "bilingual"
                        ? t("quickPreview.modeBilingual")
                        : mode === "zh"
                          ? t("quickPreview.modeZh")
                          : t("quickPreview.modeEn")}
                    </button>
                  ))}
                </div>
              </div>

              <div
                className={cn(
                  "min-h-[84px] break-words py-2 leading-[1.22] select-text transition-colors duration-200",
                  previewUnloaded ? "text-muted-foreground/45" : "text-foreground"
                )}
                style={{
                  ...fontStyleObj,
                  fontSize: "44px",
                }}
              >
                {heroSpecimen}
              </div>

              {/* Variable Font Axes Sliders (if variable) */}
              {activeAxes.length > 0 && (
                <div className="border-t border-border/60 pt-3">
                  <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                    {activeAxes.map((ax) => {
                      const val = axisValues[ax.tag] ?? ax.defaultValue;
                      return (
                        <div key={ax.tag} className="space-y-1">
                          <div className="flex items-center justify-between text-[11.5px]">
                            <span className="rounded bg-surface px-1.5 py-0.5 font-mono font-semibold text-foreground">
                              {ax.tag}
                            </span>
                            <span className="font-mono text-muted-foreground tabular-nums">
                              {val} ({ax.minValue}..{ax.maxValue})
                            </span>
                          </div>
                          <input
                            type="range"
                            min={ax.minValue}
                            max={ax.maxValue}
                            step={ax.maxValue - ax.minValue > 20 ? 1 : 0.1}
                            value={val}
                            onChange={(e) =>
                              setAxisValues((prev) => ({
                                ...prev,
                                [ax.tag]: Number(e.target.value),
                              }))
                            }
                            className="h-1 w-full cursor-pointer accent-[hsl(var(--primary))]"
                          />
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}
            </div>

            {/* Editorial Typography Layout Specimen */}
            <div className="rounded-xl border border-border/70 bg-card/75 p-5 space-y-4">
              <div className="flex items-center justify-between">
                <span className="text-xs font-semibold tracking-tight text-foreground/85">
                  {t("quickPreview.editorialTitle")}
                </span>
                <span className="font-mono text-[11px] text-muted-foreground">
                  28px / 15px / 14px
                </span>
              </div>

              <div
                className={cn(
                  "space-y-5 transition-colors duration-200",
                  previewUnloaded ? "text-muted-foreground/45" : "text-foreground"
                )}
              >
                {showZhEditorial && (
                  <div className="space-y-2.5 rounded-xl bg-background/60 p-4">
                    <div
                      className="text-[11px] uppercase tracking-[0.18em] text-primary/85"
                      style={fontStyleObj}
                    >
                      {t("quickPreview.editorialKickerZh")}
                    </div>
                    <div
                      className="text-[28px] leading-[1.28] tracking-[-0.01em] select-text"
                      style={fontStyleObj}
                    >
                      {t("quickPreview.editorialHeadlineZh")}
                    </div>
                    <div
                      className="text-[15px] leading-[1.6] text-foreground/80 select-text"
                      style={fontStyleObj}
                    >
                      {t("quickPreview.editorialDeckZh")}
                    </div>
                    <p
                      className="text-[14px] leading-[1.8] text-foreground/85 select-text"
                      style={fontStyleObj}
                    >
                      {t("quickPreview.editorialBodyZh")}
                    </p>
                    <div
                      className="flex flex-wrap items-center justify-between gap-2 border-t border-border/50 pt-2.5 text-[12px] text-muted-foreground select-text"
                      style={fontStyleObj}
                    >
                      <span>{t("quickPreview.editorialMetaTag")}</span>
                      <span>2026.12 · 14pt / 1.8</span>
                    </div>
                  </div>
                )}

                {showEnEditorial && (
                  <div className="space-y-2.5 rounded-xl bg-background/60 p-4">
                    <div
                      className="text-[11px] uppercase tracking-[0.18em] text-primary/85"
                      style={fontStyleObj}
                    >
                      {t("quickPreview.editorialKickerEn")}
                    </div>
                    <div
                      className="text-[28px] leading-[1.2] tracking-[-0.015em] select-text"
                      style={fontStyleObj}
                    >
                      {t("quickPreview.editorialHeadlineEn")}
                    </div>
                    <div
                      className="text-[15px] leading-[1.55] text-foreground/80 select-text"
                      style={fontStyleObj}
                    >
                      {t("quickPreview.editorialDeckEn")}
                    </div>
                    <p
                      className="text-[14px] leading-[1.75] text-foreground/85 select-text"
                      style={fontStyleObj}
                    >
                      {t("quickPreview.editorialBodyEn")}
                    </p>
                  </div>
                )}
              </div>
            </div>

            {/* Type Scale Waterfall */}
            <div className="rounded-xl border border-border/70 bg-card/75 p-4 space-y-2.5">
              <div className="text-xs font-semibold tracking-tight text-foreground/85">
                {t("quickPreview.waterfallTitle")}
              </div>
              <div className="space-y-1.5">
                {WATERFALL_SIZES.map((sz) => (
                  <div
                    key={sz}
                    className="flex items-baseline gap-3 border-b border-border/40 pb-1.5 last:border-b-0 last:pb-0"
                  >
                    <span className="w-9 shrink-0 font-mono text-[11px] text-muted-foreground tabular-nums">
                      {sz}px
                    </span>
                    <div
                      className={cn(
                        "flex-1 truncate select-text leading-snug transition-colors duration-200",
                        previewUnloaded ? "text-muted-foreground/45" : "text-foreground"
                      )}
                      style={{
                        ...fontStyleObj,
                        fontSize: `${sz}px`,
                      }}
                    >
                      {heroSpecimen}
                    </div>
                  </div>
                ))}
              </div>
            </div>

            {/* Character Set & Numerals */}
            <div className="rounded-xl border border-border/70 bg-card/75 p-4 space-y-3">
              <div className="text-xs font-semibold tracking-tight text-foreground/85">
                {t("quickPreview.charsetTitle")}
              </div>
              {showZhEditorial && (
                <div className="space-y-1">
                  <div className="text-[11px] text-muted-foreground">
                    {t("quickPreview.cjkSampleLabel")}
                  </div>
                  <div className="grid grid-cols-8 gap-1.5">
                    {CJK_STROKE_CHARS.map((ch) => (
                      <div
                        key={ch}
                        className={cn(
                          "flex h-12 items-center justify-center rounded-lg bg-background/70 text-[26px] select-text",
                          previewUnloaded ? "text-muted-foreground/45" : "text-foreground"
                        )}
                        style={fontStyleObj}
                      >
                        {ch}
                      </div>
                    ))}
                  </div>
                </div>
              )}
              <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                <div className="rounded-lg bg-background/60 p-2.5 space-y-1">
                  <div className="text-[11px] text-muted-foreground">
                    {t("quickPreview.latinUpperLabel")}
                  </div>
                  <div
                    className={cn(
                      "break-all text-[18px] leading-relaxed tracking-wide select-text",
                      previewUnloaded ? "text-muted-foreground/45" : "text-foreground"
                    )}
                    style={fontStyleObj}
                  >
                    {LATIN_UPPER}
                  </div>
                </div>
                <div className="rounded-lg bg-background/60 p-2.5 space-y-1">
                  <div className="text-[11px] text-muted-foreground">
                    {t("quickPreview.latinLowerLabel")}
                  </div>
                  <div
                    className={cn(
                      "break-all text-[18px] leading-relaxed tracking-wide select-text",
                      previewUnloaded ? "text-muted-foreground/45" : "text-foreground"
                    )}
                    style={fontStyleObj}
                  >
                    {LATIN_LOWER}
                  </div>
                </div>
              </div>
              <div className="rounded-lg bg-background/60 p-2.5 space-y-1">
                <div className="text-[11px] text-muted-foreground">
                  {t("quickPreview.digitsSymbolsLabel")}
                </div>
                <div
                  className={cn(
                    "break-all text-[18px] leading-relaxed tracking-wider select-text",
                    previewUnloaded ? "text-muted-foreground/45" : "text-foreground"
                  )}
                  style={fontStyleObj}
                >
                  {DIGITS_SYMBOLS}
                </div>
              </div>
            </div>
          </div>

          {/* Right Column: Detailed Font Information */}
          <div className="min-w-0 space-y-3.5 text-xs">
            {/* License & Commercial */}
            <div className="rounded-xl border border-border/70 bg-card/75 p-3.5 space-y-2.5">
              <div className="flex items-center justify-between gap-2">
                <span className="font-semibold text-foreground/90">
                  {t("quickPreview.licenseTitle")}
                </span>
                <span
                  className={cn(
                    "inline-flex items-center gap-1 rounded-md px-2 py-0.5 text-[11px] font-medium",
                    licBadge.className
                  )}
                >
                  {licBadge.safe ? (
                    <ShieldCheck className="h-3 w-3" />
                  ) : (
                    <AlertTriangle className="h-3 w-3" />
                  )}
                  <span>{t(licBadge.key)}</span>
                </span>
              </div>
              {licHint && (
                <p className="text-[11.5px] leading-relaxed text-muted-foreground">
                  {t(licHint)}
                </p>
              )}
              {f.licenseNote && (
                <div className="rounded-lg bg-background/65 px-2.5 py-1.5 text-[11.5px] text-foreground/85">
                  {f.licenseNote}
                </div>
              )}
              {f.licenseExpiresAt && (
                <div className="font-mono text-[11px] text-muted-foreground">
                  Exp: {f.licenseExpiresAt}
                </div>
              )}
            </div>

            {f.licenseRef && <LicenseReferenceCard font={f} />}

            {/* Core Font Metadata */}
            <div className="rounded-xl border border-border/70 bg-card/75 p-3.5 space-y-2.5">
              <div className="font-semibold text-foreground/90">
                {t("quickPreview.infoTitle")}
              </div>
              <dl className="space-y-2 text-[11.5px]">
                <MetaRow
                  label={t("quickPreview.familyName")}
                  value={
                    f.familyZh && f.familyEn && f.familyZh !== f.familyEn
                      ? `${f.familyZh} / ${f.familyEn}`
                      : f.familyZh || f.familyEn || f.displayName
                  }
                />
                <MetaRow
                  label={t("quickPreview.subfamily")}
                  value={`${f.subfamily || "Regular"} · W${f.weightClass}${f.isItalic ? " · Italic" : ""}`}
                />
                {f.postscriptName && (
                  <MetaRow
                    label={t("quickPreview.postscript")}
                    value={f.postscriptName}
                    mono
                    onCopy={
                      onCopyText
                        ? () => onCopyText(t("quickPreview.postscript"), f.postscriptName)
                        : undefined
                    }
                  />
                )}
                {f.fullName && f.fullName !== titleName && (
                  <MetaRow label={t("quickPreview.fullName")} value={f.fullName} />
                )}
                <MetaRow
                  label={t("quickPreview.formatSize")}
                  value={`${(f.fileExt || "—").toUpperCase()} · ${formatBytes(f.fileSize)}`}
                  mono
                />
                {versionStr && (
                  <MetaRow label={t("quickPreview.version")} value={versionStr} mono />
                )}
                {designer && (
                  <MetaRow label={t("quickPreview.designer")} value={designer} />
                )}
                {manufacturer && (
                  <MetaRow label={t("quickPreview.manufacturer")} value={manufacturer} />
                )}
                <div className="space-y-1 pt-1 border-t border-border/50">
                  <div className="flex items-center justify-between gap-2 text-muted-foreground">
                    <span>{t("quickPreview.source")}</span>
                    {isLocalFile && (
                      <button
                        type="button"
                        onClick={() =>
                          revealInExplorer(f.filePath).catch((err) =>
                            onNotify?.(String(err))
                          )
                        }
                        className="inline-flex items-center gap-1 text-[11px] text-primary hover:underline"
                      >
                        <FolderOpen className="h-3 w-3" />
                        <span>{t("quickPreview.revealFile")}</span>
                      </button>
                    )}
                  </div>
                  <div
                    className="break-all rounded-md bg-background/60 px-2 py-1 font-mono text-[11px] text-foreground/80"
                    title={f.filePath}
                  >
                    {f.filePath || sourceLabel}
                  </div>
                </div>
                {copyrightStr && (
                  <div className="space-y-1 pt-1 border-t border-border/50">
                    <div className="text-muted-foreground">
                      {t("quickPreview.copyright")}
                    </div>
                    <div className="text-[11px] leading-relaxed text-muted-foreground/90">
                      {copyrightStr}
                    </div>
                  </div>
                )}
              </dl>
            </div>

            {/* Classification, Scripts, Tags & Collections */}
            <div className="rounded-xl border border-border/70 bg-card/75 p-3.5 space-y-2.5">
              <div className="font-semibold text-foreground/90">
                {t("detail.classificationTitle")}
              </div>
              <div className="flex flex-wrap gap-1.5 text-[11px]">
                {classification.style && (
                  <span className="rounded-md bg-primary/12 px-2 py-0.5 font-medium text-primary">
                    {styleLabel(classification.style, t)}
                  </span>
                )}
                <span className="rounded-md bg-surface px-2 py-0.5 text-foreground/85">
                  {t(BRAND_LABEL_KEYS[classification.brand])}
                </span>
                {classification.scripts.length > 0 && (
                  <span className="rounded-md bg-surface px-2 py-0.5 text-muted-foreground">
                    {formatScriptsLabel(classification.scripts, t)}
                  </span>
                )}
              </div>

              {(fontCollections.length > 0 || f.tags.length > 0) && (
                <div className="flex flex-wrap gap-1.5 border-t border-border/50 pt-2">
                  {fontCollections.map((col) => {
                    const dotColor = normalizeCollectionColor(col.color);
                    return (
                      <span
                        key={col.id}
                        className="inline-flex items-center gap-1 rounded-md bg-background/70 px-2 py-0.5 text-[11px] text-foreground/85"
                      >
                        {dotColor && (
                          <span
                            className="h-2 w-2 rounded-full"
                            style={{ backgroundColor: dotColor }}
                          />
                        )}
                        <span>{col.name}</span>
                      </span>
                    );
                  })}
                  {f.tags.map((tag) => (
                    <span
                      key={tag}
                      className="inline-flex items-center gap-1 rounded-md bg-surface px-2 py-0.5 text-[11px] text-muted-foreground"
                    >
                      <Tag className="h-2.5 w-2.5" />
                      <span>{tag}</span>
                    </span>
                  ))}
                </div>
              )}
            </div>

            {/* Technical Metrics & OpenType Features (Local fonts) */}
            {(loadingInternals || internalInfo) && (
              <div className="rounded-xl border border-border/70 bg-card/75 p-3.5 space-y-2.5">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-semibold text-foreground/90">
                    {t("quickPreview.metricsTitle")}
                  </span>
                  {loadingInternals && (
                    <Loader2 className="h-3 w-3 animate-spin text-muted-foreground" />
                  )}
                </div>
                {internalInfo && (
                  <>
                    <div className="grid grid-cols-2 gap-2 text-[11px]">
                      <MetricBox
                        label={t("quickPreview.glyphCount")}
                        value={internalInfo.numberOfGlyphs.toLocaleString()}
                      />
                      <MetricBox
                        label={t("quickPreview.upm")}
                        value={String(internalInfo.unitsPerEm)}
                      />
                      <MetricBox
                        label={t("quickPreview.ascDesc")}
                        value={`${internalInfo.ascender} / ${internalInfo.descender}`}
                      />
                      <MetricBox
                        label="Cap / x-Height"
                        value={`${internalInfo.capHeight ?? "—"} / ${internalInfo.xHeight ?? "—"}`}
                      />
                    </div>
                    {(internalInfo.isMonospaced || internalInfo.isVariable) && (
                      <div className="flex flex-wrap gap-1.5 text-[11px]">
                        {internalInfo.isMonospaced && (
                          <span className="rounded-md bg-surface px-2 py-0.5 text-muted-foreground">
                            {t("quickPreview.monospaced")}
                          </span>
                        )}
                        {internalInfo.isVariable && (
                          <span className="rounded-md bg-primary/12 px-2 py-0.5 font-medium text-primary">
                            {t("quickPreview.variableFont")}
                          </span>
                        )}
                      </div>
                    )}
                    {internalInfo.opentypeFeatures.length > 0 && (
                      <div className="space-y-1.5 border-t border-border/50 pt-2">
                        <div className="text-[11px] text-muted-foreground">
                          {t("quickPreview.features")} ({internalInfo.opentypeFeatures.length})
                        </div>
                        <div className="flex flex-wrap gap-1">
                          {internalInfo.opentypeFeatures.slice(0, 24).map((feat) => (
                            <span
                              key={feat}
                              className="rounded bg-background/75 px-1.5 py-0.5 font-mono text-[10.5px] text-foreground/80"
                            >
                              {feat}
                            </span>
                          ))}
                          {internalInfo.opentypeFeatures.length > 24 && (
                            <span className="px-1 py-0.5 font-mono text-[10.5px] text-muted-foreground">
                              +{internalInfo.opentypeFeatures.length - 24}
                            </span>
                          )}
                        </div>
                      </div>
                    )}
                  </>
                )}
              </div>
            )}
          </div>
        </div>

        {/* Footer with keyboard hints and prev/next navigation */}
        <div className="flex shrink-0 items-center justify-between gap-3 border-t border-border/80 bg-surface/65 px-5 py-2.5 text-[11.5px] text-muted-foreground">
          <div className="flex flex-wrap items-center gap-3">
            <span className="inline-flex items-center gap-1.5">
              <kbd className="rounded border border-border bg-background px-1.5 py-0.5 font-mono text-[10.5px] text-foreground">
                Space
              </kbd>
              <span>/</span>
              <kbd className="rounded border border-border bg-background px-1.5 py-0.5 font-mono text-[10.5px] text-foreground">
                Esc
              </kbd>
              <span>{t("quickPreview.closeHint").replace(/^Space\s*\/\s*Esc\s*/i, "")}</span>
            </span>
            {fonts.length > 1 && onSelectPreviewFont && (
              <span className="hidden items-center gap-1.5 sm:inline-flex">
                <kbd className="rounded border border-border bg-background px-1.5 py-0.5 font-mono text-[10.5px] text-foreground">
                  ←
                </kbd>
                <kbd className="rounded border border-border bg-background px-1.5 py-0.5 font-mono text-[10.5px] text-foreground">
                  →
                </kbd>
                <span>{t("quickPreview.navHint").replace(/^←\s*\/\s*→\s*/i, "")}</span>
              </span>
            )}
          </div>

          {fonts.length > 1 && currentIdx >= 0 && onSelectPreviewFont && (
            <div className="flex items-center gap-1.5">
              <span className="font-mono text-[11px] tabular-nums">
                {currentIdx + 1} / {fonts.length}
              </span>
              <button
                type="button"
                disabled={!canNavPrev}
                onClick={() => canNavPrev && onSelectPreviewFont(fonts[currentIdx - 1])}
                title={t("quickPreview.prevFont")}
                className="flex h-6 w-6 items-center justify-center rounded-md border border-border/70 bg-background text-foreground transition-colors hover:bg-accent disabled:opacity-35 disabled:pointer-events-none"
              >
                <ChevronLeft className="h-3.5 w-3.5" />
              </button>
              <button
                type="button"
                disabled={!canNavNext}
                onClick={() => canNavNext && onSelectPreviewFont(fonts[currentIdx + 1])}
                title={t("quickPreview.nextFont")}
                className="flex h-6 w-6 items-center justify-center rounded-md border border-border/70 bg-background text-foreground transition-colors hover:bg-accent disabled:opacity-35 disabled:pointer-events-none"
              >
                <ChevronRight className="h-3.5 w-3.5" />
              </button>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};

const MetaRow: React.FC<{
  label: string;
  value: string;
  mono?: boolean;
  onCopy?: () => void;
}> = ({ label, value, mono, onCopy }) => (
  <div className="flex items-start justify-between gap-3">
    <dt className="shrink-0 text-muted-foreground">{label}</dt>
    <dd className="flex min-w-0 items-center gap-1 text-right text-foreground/90">
      <span className={cn("break-all", mono && "font-mono text-[11px]")}>{value}</span>
      {onCopy && (
        <button
          type="button"
          onClick={onCopy}
          className="shrink-0 rounded p-0.5 text-muted-foreground hover:bg-accent hover:text-foreground transition-colors"
        >
          <Copy className="h-3 w-3" />
        </button>
      )}
    </dd>
  </div>
);

const MetricBox: React.FC<{ label: string; value: string }> = ({ label, value }) => (
  <div className="rounded-lg bg-background/60 px-2.5 py-1.5">
    <div className="text-[10.5px] text-muted-foreground">{label}</div>
    <div className="mt-0.5 font-mono text-xs font-medium text-foreground tabular-nums">
      {value}
    </div>
  </div>
);
