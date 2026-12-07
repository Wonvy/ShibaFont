import React, { useEffect, useState } from "react";
import {
  AlertTriangle,
  CheckCircle2,
  Cloud,
  CloudDownload,
  ExternalLink,
  CloudUpload,
  Copy,
  FileCode2,
  FolderOpen,
  Grid,
  Grid3X3,
  Loader2,
  PanelRightClose,
  Power,
  Search,
  Send,
  ShieldCheck,
  Star,
  Tag,
  ZoomIn,
} from "lucide-react";
import type {
  BatchCurateRequest,
  FontCollection,
  FontInternalInfo,
  FontRecord,
  GlyphEntry,
  LicenseTier,
  TargetAppInfo,
  TextCoverageResult,
} from "../types";
import {
  BRAND_CATEGORIES,
  BRAND_LABEL_KEYS,
  SCRIPT_CATEGORIES,
  SCRIPT_LABEL_KEYS,
  classifyFont,
  formatScriptsLabel,
  isCustomStyle,
  styleLabel,
  type AutoFilterState,
} from "../lib/fontClassifier";
import { normalizeCollectionColor } from "../lib/collectionColors";
import { useStyleOptions } from "../lib/customStyles";
import {
  acquireFontFace,
  canUsePreviewSubset,
  getCachedFontFaceState,
  isCloudPreviewUnloaded,
  isPreviewUnloaded,
  type FontFaceLoadMode,
  type FontFaceLoadResult,
} from "../lib/fontLoader";
import { resolveTargetAppDisplay, TargetAppIcon } from "./FontToolbar";
import {
  checkFontCoverage,
  inspectFontInternals,
  listFontGlyphs,
  revealInExplorer,
} from "../lib/tauri";
import { useI18n } from "../lib/i18n";
import { licenseHintKey } from "../lib/licenseHint";
import { cn } from "../lib/utils";
import { Button } from "./ui/button";
import { LicenseReferenceCard } from "./LicenseReferenceCard";
import { SystemFontCard } from "./SystemFontCard";
import { isPublicDownloadBlocked } from "../lib/licenseReference";

export type InspectorTab = "overview" | "glyphs" | "internals";

interface FontDetailDrawerProps {
  font: FontRecord | null;
  isHoverPreview?: boolean;
  previewText: string;
  collections: FontCollection[];
  apiBaseUrl: string | null;
  activeTab: InspectorTab;
  onChangeTab: (tab: InspectorTab) => void;
  onCollapse: () => void;
  onApply: (font: FontRecord) => void;
  targetApp?: TargetAppInfo;
  targetMode?: string;
  onToggleActivate: (font: FontRecord) => void;
  onToggleFavorite: (font: FontRecord) => void;
  onUpdateTags: (fontId: string, tags: string[]) => void;
  onToggleCollection: (fontId: string, collectionId: string, member: boolean) => void;
  onUpdateLicense?: (
    fontIds: string[],
    tier: LicenseTier,
    note: string | null,
    expiresAt: string | null,
    applyToFamily: boolean
  ) => Promise<void>;
  onCurateFonts?: (req: BatchCurateRequest) => Promise<void>;
  /** Curator mode unlocks standard style/brand/script editing in the drawer. */
  curatorMode?: boolean;
  /** Clicking a read-only classification pill filters the library by that attribute. */
  onQuickFilter?: (patch: Partial<AutoFilterState>) => void;
  onSyncSingleFont: (font: FontRecord) => void;
  canUploadPrivate?: boolean;
  onNotify: (msg: string) => void;
  width?: number;
}

const WATERFALL_SIZES = [14, 18, 24, 34, 48];
const LOUPE_GLYPH_CHIPS = ["永", "龙", "字", "A", "g", "R", "8", "&"];

const AXIS_NAME_ZH: Record<string, string> = {
  wght: "字重",
  wdth: "字宽",
  opsz: "视觉字号",
  slnt: "倾斜",
  ital: "斜体",
  GRAD: "粗细微调",
};

const AXIS_NAME_EN: Record<string, string> = {
  wght: "Weight",
  wdth: "Width",
  opsz: "Optical Size",
  slnt: "Slant",
  ital: "Italic",
  GRAD: "Grade",
};

const OT_FEATURE_LABELS: Record<string, { zh: string; en: string }> = {
  liga: { zh: "标准连字", en: "Standard Ligatures" },
  dlig: { zh: "自由连字", en: "Discretionary Ligatures" },
  calt: { zh: "上下文替换", en: "Contextual Alternates" },
  kern: { zh: "字偶距", en: "Kerning" },
  smcp: { zh: "小型大写", en: "Small Caps" },
  c2sc: { zh: "大写转小大写", en: "Caps to Small Caps" },
  tnum: { zh: "等宽数字", en: "Tabular Figures" },
  pnum: { zh: "比例数字", en: "Proportional Figures" },
  onum: { zh: "旧式数字", en: "Oldstyle Figures" },
  lnum: { zh: "等高数字", en: "Lining Figures" },
  zero: { zh: "斜杠零", en: "Slashed Zero" },
  frac: { zh: "分数排版", en: "Fractions" },
  swsh: { zh: "花饰字形", en: "Swash" },
  salt: { zh: "风格替换", en: "Stylistic Alternates" },
  vert: { zh: "竖排替代", en: "Vertical Alternates" },
  sups: { zh: "上标", en: "Superscript" },
  subs: { zh: "下标", en: "Subscript" },
};

const OT_PRIORITY_TAGS = [
  "liga",
  "dlig",
  "calt",
  "kern",
  "smcp",
  "c2sc",
  "tnum",
  "onum",
  "lnum",
  "pnum",
  "zero",
  "frac",
  "swsh",
  "salt",
  "vert",
  "sups",
  "subs",
];

function getOtFeatureLabel(tag: string, isEn: boolean): string {
  const known = OT_FEATURE_LABELS[tag];
  if (known) return isEn ? known.en : known.zh;
  if (/^ss\d{2}$/i.test(tag)) {
    const num = tag.slice(2);
    return isEn ? `Stylistic Set ${num}` : `风格集 ${num}`;
  }
  if (/^cv\d{2}$/i.test(tag)) {
    const num = tag.slice(2);
    return isEn ? `Character Variant ${num}` : `字符变体 ${num}`;
  }
  return tag;
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export const FontDetailDrawer: React.FC<FontDetailDrawerProps> = ({
  font,
  isHoverPreview = false,
  previewText,
  collections,
  apiBaseUrl,
  activeTab,
  onChangeTab,
  onCollapse,
  onApply,
  targetApp,
  targetMode,
  onToggleActivate,
  onToggleFavorite,
  onUpdateTags,
  onToggleCollection,
  onUpdateLicense,
  onCurateFonts,
  curatorMode = false,
  onQuickFilter,
  onSyncSingleFont,
  canUploadPrivate = false,
  onNotify,
  width,
}) => {
  const { t, locale } = useI18n();
  const styleOptions = useStyleOptions();
  const [faceEntry, setFaceEntry] = useState<{
    fontId: string;
    mode: FontFaceLoadMode;
    state: FontFaceLoadResult;
  }>({
    fontId: "",
    mode: "full",
    state: {
      cssFamily: "sans-serif",
      status: "idle",
      quality: "none",
    },
  });
  const [tagInput, setTagInput] = useState("");
  const [licTier, setLicTier] = useState<LicenseTier>(
    (font?.licenseTier as LicenseTier) || "commercial_check"
  );
  const [licNote, setLicNote] = useState(font?.licenseNote || "");
  const [licExpires, setLicExpires] = useState(font?.licenseExpiresAt || "");
  const [savingLic, setSavingLic] = useState(false);
  const [loupeGlyph, setLoupeGlyph] = useState("永");
  const [loupeZoom, setLoupeZoom] = useState(1.6);
  const [showGuides, setShowGuides] = useState(true);
  const [internalInfo, setInternalInfo] = useState<FontInternalInfo | null>(null);
  const [loadingInternals, setLoadingInternals] = useState(false);
  const [internalsError, setInternalsError] = useState<string | null>(null);
  const [coverage, setCoverage] = useState<TextCoverageResult | null>(null);
  const [glyphSearch, setGlyphSearch] = useState("");
  const [glyphs, setGlyphs] = useState<GlyphEntry[]>([]);
  const [glyphTotal, setGlyphTotal] = useState(0);
  const [loadingGlyphs, setLoadingGlyphs] = useState(false);
  const [loadingMoreGlyphs, setLoadingMoreGlyphs] = useState(false);
  const [glyphError, setGlyphError] = useState<string | null>(null);
  const [axisValues, setAxisValues] = useState<Record<string, number>>({});
  const [otFeatures, setOtFeatures] = useState<Record<string, boolean>>({});
  const [otSampleText, setOtSampleText] = useState("fi fl 0123456789 1/2 ABC abc 永字八法");

  const hasCustomTypography =
    Object.keys(otFeatures).length > 0 || Boolean(font?.isVariable);
  const neededPreviewText = `${previewText} ${loupeGlyph} ${t("detail.waterfallText")}`;
  const desiredFaceMode: FontFaceLoadMode =
    !font
      ? "full"
      : activeTab === "glyphs" || hasCustomTypography
        ? "full"
        : canUsePreviewSubset(font, neededPreviewText)
          ? "preview"
          : "full";

  const faceState: FontFaceLoadResult = !font
    ? { cssFamily: "sans-serif", status: "idle", quality: "none" }
    : faceEntry.fontId === font.id && faceEntry.mode === desiredFaceMode
      ? faceEntry.state
      : getCachedFontFaceState(font, desiredFaceMode);

  useEffect(() => {
    if (!font) return;
    const initial = getCachedFontFaceState(font, desiredFaceMode);
    if (initial.status === "loaded") {
      setFaceEntry({ fontId: font.id, mode: desiredFaceMode, state: initial });
      return;
    }
    const shouldLoad = Boolean(apiBaseUrl) || font.filePath.startsWith("blob:");
    setFaceEntry({
      fontId: font.id,
      mode: desiredFaceMode,
      state:
        shouldLoad && initial.status === "idle"
          ? { ...initial, status: "loading" }
          : initial,
    });
    let cancelled = false;
    const handle = acquireFontFace(font, apiBaseUrl, {
      mode: desiredFaceMode,
      dwellMs: 0,
    });
    handle.promise.then((res) => {
      if (!cancelled) {
        setFaceEntry({ fontId: font.id, mode: desiredFaceMode, state: res });
      }
    });
    return () => {
      cancelled = true;
      handle.cancel();
    };
  }, [font, apiBaseUrl, desiredFaceMode]);

  const fontId = font?.id;
  const fontFilePath = font?.filePath;

  useEffect(() => {
    if (!font) return;
    setLicTier(((font.licenseTier as LicenseTier) || "commercial_check"));
    setLicNote(font.licenseNote || "");
    setLicExpires(font.licenseExpiresAt || "");
  }, [font?.id, font?.licenseTier, font?.licenseNote, font?.licenseExpiresAt]);

  const handleSaveLicense = async (applyToFamily: boolean) => {
    if (!font || !onUpdateLicense) return;
    setSavingLic(true);
    try {
      await onUpdateLicense(
        [font.id],
        licTier,
        licNote.trim() ? licNote.trim() : null,
        licExpires.trim() ? licExpires.trim() : null,
        applyToFamily
      );
    } finally {
      setSavingLic(false);
    }
  };

  useEffect(() => {
    setOtFeatures({});
    setInternalInfo(null);
    if (!font) {
      setAxisValues({});
      return;
    }
    const init: Record<string, number> = {};
    for (const ax of font.variableAxes || []) {
      init[ax.tag] = ax.defaultValue;
    }
    setAxisValues(init);
  }, [fontId]);

  useEffect(() => {
    if (!fontId || !fontFilePath || (activeTab !== "internals" && activeTab !== "overview")) return;
    if (fontFilePath.startsWith("blob:") || fontFilePath.startsWith("cloud://")) {
      setInternalInfo(null);
      if (activeTab === "internals") {
        setInternalsError(t("internals.localOnly"));
      }
      return;
    }
    if (internalInfo && activeTab === "overview") return;
    let cancelled = false;
    if (activeTab === "internals") {
      setLoadingInternals(true);
      setInternalsError(null);
    }
    const timer = window.setTimeout(() => {
      inspectFontInternals(fontId)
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
        .catch((err) => {
          if (!cancelled && activeTab === "internals") setInternalsError(String(err));
        })
        .finally(() => {
          if (!cancelled) setLoadingInternals(false);
        });
    }, activeTab === "internals" ? 120 : 220);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fontId, fontFilePath, activeTab]);

  useEffect(() => {
    if (
      !fontId ||
      !fontFilePath ||
      fontFilePath.startsWith("cloud://") ||
      fontFilePath.startsWith("blob:") ||
      !previewText.trim()
    ) {
      setCoverage(null);
      return;
    }
    let cancelled = false;
    const timer = window.setTimeout(() => {
      checkFontCoverage(fontId, previewText)
        .then((res) => {
          if (!cancelled) setCoverage(res);
        })
        .catch(() => {
          if (!cancelled) setCoverage(null);
        });
    }, 220);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [fontId, fontFilePath, previewText]);

  useEffect(() => {
    if (!fontId || activeTab !== "glyphs") return;
    if (!fontFilePath || fontFilePath.startsWith("cloud://") || fontFilePath.startsWith("blob:")) {
      setGlyphs([]);
      setGlyphTotal(0);
      setGlyphError(t("inspector.glyphEmpty"));
      return;
    }
    let cancelled = false;
    setLoadingGlyphs(true);
    setGlyphError(null);
    const timer = window.setTimeout(() => {
      listFontGlyphs(fontId, 0, 180, glyphSearch)
        .then((res) => {
          if (!cancelled) {
            setGlyphs(res.items);
            setGlyphTotal(res.totalCodepoints);
          }
        })
        .catch((err) => {
          if (!cancelled) {
            setGlyphs([]);
            setGlyphTotal(0);
            setGlyphError(String(err));
          }
        })
        .finally(() => {
          if (!cancelled) setLoadingGlyphs(false);
        });
    }, 150);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [fontId, fontFilePath, activeTab, glyphSearch, t]);

  const handleLoadMoreGlyphs = async () => {
    if (!fontId || loadingMoreGlyphs || glyphs.length >= glyphTotal) return;
    setLoadingMoreGlyphs(true);
    try {
      const res = await listFontGlyphs(fontId, glyphs.length, 180, glyphSearch);
      setGlyphs((prev) => [...prev, ...res.items]);
      setGlyphTotal(res.totalCodepoints);
    } catch {
      // ignore
    } finally {
      setLoadingMoreGlyphs(false);
    }
  };

  if (!font) {
    return (
      <aside
        className="flex h-full shrink-0 flex-col bg-surface select-none"
        style={{ width: width ?? 360 }}
      >
        <div className="flex items-center justify-between px-4 pt-3.5 pb-2.5">
          <span className="text-xs font-medium text-muted-foreground">
            {t("inspector.title")}
          </span>
          <button
            type="button"
            onClick={onCollapse}
            title={t("inspector.collapse")}
            className="rounded-lg p-1 text-muted-foreground hover:bg-accent hover:text-foreground"
          >
            <PanelRightClose className="h-4 w-4" />
          </button>
        </div>
        <div className="flex flex-1 items-center justify-center p-6 text-center text-xs text-muted-foreground">
          {t("inspector.selectHint")}
        </div>
      </aside>
    );
  }

  const cssFamily = faceState.cssFamily;
  const cloudUnloaded = isCloudPreviewUnloaded(font, faceState.status);
  const previewUnloaded = isPreviewUnloaded(font, faceState.status);
  const targetDisplay = resolveTargetAppDisplay(targetApp, targetMode);
  const titleName =
    locale.startsWith("en") ? font.familyEn || font.displayName : font.displayName;

  const copyText = async (label: string, val: string) => {
    try {
      await navigator.clipboard.writeText(val);
      onNotify(`${t("common.copied", { label })}: ${val}`);
    } catch {
      onNotify(t("common.copyFailed"));
    }
  };

  const handleAddTag = () => {
    const clean = tagInput.trim();
    if (!clean) return;
    if (!font.tags.includes(clean)) {
      onUpdateTags(font.id, [...font.tags, clean]);
    }
    setTagInput("");
  };

  const loupePx = Math.round(74 * loupeZoom);
  const activeAxes =
    font.variableAxes && font.variableAxes.length > 0
      ? font.variableAxes
      : internalInfo?.axes || [];
  const variationCss =
    activeAxes.length > 0
      ? activeAxes
          .map((ax) => `"${ax.tag}" ${axisValues[ax.tag] ?? ax.defaultValue}`)
          .join(", ")
      : undefined;

  const activeOtEntries = Object.entries(otFeatures);
  const featureSettingsCss =
    activeOtEntries.length > 0
      ? activeOtEntries.map(([tag, on]) => `"${tag}" ${on ? 1 : 0}`).join(", ")
      : undefined;

  const toggleOtFeature = (tag: string) => {
    setOtFeatures((prev) => {
      const next = { ...prev };
      if (!(tag in next)) {
        next[tag] = true;
      } else if (next[tag] === true) {
        next[tag] = false;
      } else {
        delete next[tag];
      }
      return next;
    });
  };

  const sortedOtFeatures = (() => {
    const list = internalInfo?.opentypeFeatures || [];
    if (list.length === 0) return [];
    const rank = (tag: string) => {
      const idx = OT_PRIORITY_TAGS.indexOf(tag);
      if (idx !== -1) return idx;
      if (/^ss\d{2}$/i.test(tag)) return 100 + Number(tag.slice(2));
      return 500;
    };
    return [...list].sort((a, b) => rank(a) - rank(b) || a.localeCompare(b));
  })();

  return (
    <aside
      className="flex h-full shrink-0 flex-col bg-surface select-none"
      style={{ width: width ?? 360 }}
    >
      {/* Header + Collapse */}
      <div className="flex items-center justify-between px-4 pt-3.5 pb-2.5">
        <div className="min-w-0">
          <div className="flex items-center gap-1.5 min-w-0">
            <h3 className="truncate text-[13.5px] font-semibold text-foreground">
              {titleName}
            </h3>
            {isHoverPreview && (
              <span className="shrink-0 rounded-md bg-primary/15 px-1.5 py-0.5 text-[12px] font-medium text-primary">
                {t("inspector.hoverPreview")}
              </span>
            )}
          </div>
          <p className="truncate text-[12px] text-muted-foreground">
            {font.familyEn} · {font.subfamily}
          </p>
        </div>
        <button
          type="button"
          onClick={onCollapse}
          title={t("inspector.collapse")}
          className="rounded-lg p-1 text-muted-foreground hover:bg-accent hover:text-foreground"
        >
          <PanelRightClose className="h-4 w-4" />
        </button>
      </div>

      {/* Inspector Tabs */}
      <div className="mx-4 mb-2 grid grid-cols-3 gap-0.5 rounded-lg bg-background/45 p-0.5">
        <button
          type="button"
          onClick={() => onChangeTab("overview")}
          className={cn(
            "flex items-center justify-center gap-1 rounded-md px-1 py-1 text-[12px] font-medium whitespace-nowrap transition-colors",
            activeTab === "overview"
              ? "bg-accent/85 text-foreground"
              : "text-muted-foreground hover:text-foreground"
          )}
        >
          <ZoomIn className="h-3.5 w-3.5 shrink-0" />
          <span className="truncate">{t("inspector.tabOverview")}</span>
        </button>
        <button
          type="button"
          onClick={() => onChangeTab("glyphs")}
          className={cn(
            "flex items-center justify-center gap-1 rounded-md px-1 py-1 text-[12px] font-medium whitespace-nowrap transition-colors",
            activeTab === "glyphs"
              ? "bg-accent/85 text-foreground"
              : "text-muted-foreground hover:text-foreground"
          )}
        >
          <Grid3X3 className="h-3.5 w-3.5 shrink-0" />
          <span className="truncate">{t("inspector.tabGlyphs")}</span>
        </button>
        <button
          type="button"
          onClick={() => onChangeTab("internals")}
          className={cn(
            "flex items-center justify-center gap-1 rounded-md px-1 py-1 text-[12px] font-medium whitespace-nowrap transition-colors",
            activeTab === "internals"
              ? "bg-accent/85 text-foreground"
              : "text-muted-foreground hover:text-foreground"
          )}
        >
          <FileCode2 className="h-3.5 w-3.5 shrink-0" />
          <span className="truncate">{t("inspector.tabInternals")}</span>
        </button>
      </div>

      {activeTab === "overview" ? (
        <div className="flex-1 overflow-y-auto px-4 py-3 space-y-3">
          {coverage && coverage.totalChars > 0 && coverage.missingChars.length > 0 && (
            <div className="flex items-start gap-2 rounded-lg bg-amber-500/10 px-2.5 py-2 text-[12px] text-muted-foreground">
              <AlertTriangle className="h-3.5 w-3.5 shrink-0 mt-0.5 text-amber-500/80" />
              <span className="leading-relaxed">
                {t("inspector.missingGlyphs", {
                  chars: coverage.missingChars.slice(0, 6).join(" "),
                  count: coverage.missingChars.length,
                })}
              </span>
            </div>
          )}

          {/* Dedicated Single-Character Detail Loupe */}
          <div
            className={cn(
              "rounded-xl p-3.5 space-y-2.5 transition-all duration-200",
              previewUnloaded
                ? "bg-muted/65 grayscale opacity-65"
                : "bg-background/50"
            )}
          >
            <div className="flex items-center justify-between gap-2">
              <span className="text-[12px] font-semibold tracking-[-0.01em] text-foreground/85">
                {t("loupe.detailTitle")}
              </span>
              <div className="flex items-center gap-1.5">
                {cloudUnloaded && (
                  <span className="inline-flex items-center gap-1 rounded-md bg-muted/70 px-1.5 py-0.5 text-[12px] text-muted-foreground">
                    {faceState.status === "loading" && (
                      <Loader2 className="h-2.5 w-2.5 animate-spin" />
                    )}
                    <span>
                      {faceState.status === "loading"
                        ? t("card.cloudLoading")
                        : t("card.cloudUnloaded")}
                    </span>
                  </span>
                )}
                <button
                  type="button"
                  onClick={() => setShowGuides((v) => !v)}
                  title={t("loupe.guidesTooltip")}
                  className={cn(
                    "inline-flex items-center gap-1 rounded-md px-2 py-0.5 text-[12px] whitespace-nowrap transition-colors",
                    showGuides
                      ? "bg-primary/15 text-primary font-medium"
                      : "bg-surface/75 text-muted-foreground hover:bg-accent/70 hover:text-foreground"
                  )}
                >
                  <Grid className="h-2.5 w-2.5" />
                  <span>{t("loupe.guides")}</span>
                </button>
              </div>
            </div>

            {/* Glyph Canvas */}
            <div
              className="relative flex h-40 items-center justify-center overflow-hidden rounded-lg bg-surface/65"
              style={
                showGuides
                  ? {
                      backgroundImage:
                        "linear-gradient(to right, hsl(var(--border) / 0.35) 1px, transparent 1px), linear-gradient(to bottom, hsl(var(--border) / 0.35) 1px, transparent 1px)",
                      backgroundSize: "16px 16px",
                    }
                  : undefined
              }
            >
              {showGuides && (
                <>
                  <div className="pointer-events-none absolute inset-x-0 top-[20%] border-t border-dashed border-sky-500/35" />
                  <div className="pointer-events-none absolute inset-x-0 top-[50%] border-t border-primary/35" />
                  <div className="pointer-events-none absolute inset-x-0 top-[76%] border-t border-amber-500/45" />
                  <div className="pointer-events-none absolute inset-y-0 left-1/2 border-l border-primary/25" />
                </>
              )}
              <span
                className={cn(
                  "relative select-text leading-none transition-colors duration-200",
                  previewUnloaded ? "text-muted-foreground/45" : "text-foreground"
                )}
                style={{
                  fontFamily: cssFamily,
                  fontSize: `${loupePx}px`,
                  fontStyle: font.isItalic ? "italic" : "normal",
                  fontVariationSettings: variationCss,
                  fontFeatureSettings: featureSettingsCss,
                }}
              >
                {loupeGlyph || "永"}
              </span>
              <span className="pointer-events-none absolute bottom-1.5 right-2 rounded-md bg-background/70 px-1.5 py-0.5 font-mono text-[12px] text-muted-foreground">
                {loupeZoom.toFixed(1)}x · {loupePx}px
              </span>
            </div>

            {/* Glyph input + quick specimen chips + zoom slider */}
            <div className="flex items-center gap-1.5">
              <input
                value={loupeGlyph}
                maxLength={4}
                onChange={(e) => setLoupeGlyph(e.target.value)}
                className="h-6 w-12 rounded-md bg-surface/75 text-center text-xs text-foreground focus:bg-background/90 focus:ring-2 focus:ring-primary/25 focus:outline-none"
              />
              <div className="flex flex-1 flex-wrap gap-1">
                {LOUPE_GLYPH_CHIPS.map((ch) => (
                  <button
                    key={ch}
                    type="button"
                    onClick={() => setLoupeGlyph(ch)}
                    className={cn(
                      "h-6 w-6 rounded-md text-xs transition-colors",
                      loupeGlyph === ch
                        ? "bg-primary/15 text-primary font-medium"
                        : "bg-surface/75 text-muted-foreground hover:bg-accent/70 hover:text-foreground"
                    )}
                  >
                    {ch}
                  </button>
                ))}
              </div>
            </div>

            <div className="flex items-center gap-2">
              <span className="text-[12px] text-muted-foreground">{t("loupe.zoom")}</span>
              <input
                type="range"
                min={1}
                max={2.4}
                step={0.1}
                value={loupeZoom}
                onChange={(e) => setLoupeZoom(Number(e.target.value))}
                className="h-1 flex-1 accent-[hsl(var(--primary))] cursor-pointer"
              />
            </div>
          </div>

          {/* Interactive Variable Font Axes Sliders */}
          {activeAxes.length > 0 && (
            <div className="rounded-xl bg-background/50 p-3.5 space-y-2.5">
              <div className="flex items-center justify-between gap-2">
                <span className="text-[12px] font-semibold tracking-[-0.01em] text-foreground/85">
                  {t("inspector.variableAxesTitle")}
                </span>
                <div className="flex items-center gap-2">
                  {variationCss && (
                    <button
                      type="button"
                      onClick={() =>
                        void copyText(
                          "CSS",
                          `font-variation-settings: ${variationCss};`
                        )
                      }
                      className="text-[11.5px] text-muted-foreground hover:text-foreground"
                    >
                      {t("inspector.copyCss")}
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => {
                      const reset: Record<string, number> = {};
                      for (const ax of activeAxes) reset[ax.tag] = ax.defaultValue;
                      setAxisValues(reset);
                    }}
                    className="text-[11.5px] text-primary hover:underline"
                  >
                    {t("filter.reset")}
                  </button>
                </div>
              </div>
              <div className="space-y-2">
                {activeAxes.map((ax) => {
                  const val = axisValues[ax.tag] ?? ax.defaultValue;
                  const axisHuman = locale.startsWith("en")
                    ? AXIS_NAME_EN[ax.tag]
                    : AXIS_NAME_ZH[ax.tag];
                  return (
                    <div key={ax.tag} className="space-y-1">
                      <div className="flex items-center justify-between gap-2 text-[12px]">
                        <div className="flex items-center gap-1.5 min-w-0">
                          <span className="rounded-md bg-surface/75 px-1.5 py-0.5 font-mono font-semibold text-foreground">
                            {ax.tag}
                          </span>
                          {axisHuman && (
                            <span className="truncate text-[11px] text-muted-foreground">
                              {axisHuman}
                            </span>
                          )}
                        </div>
                        <div className="flex items-center gap-1.5 shrink-0">
                          <input
                            type="number"
                            min={ax.minValue}
                            max={ax.maxValue}
                            step={ax.maxValue - ax.minValue > 20 ? 1 : 0.1}
                            value={val}
                            onChange={(e) => {
                              const n = Number(e.target.value);
                              if (!Number.isNaN(n)) {
                                setAxisValues((prev) => ({
                                  ...prev,
                                  [ax.tag]: Math.max(ax.minValue, Math.min(ax.maxValue, n)),
                                }));
                              }
                            }}
                            className="h-5 w-14 rounded bg-surface/80 px-1 text-right font-mono text-[11px] text-foreground tabular-nums focus:outline-none focus:ring-1 focus:ring-primary/40"
                          />
                          <span className="font-mono text-[10.5px] text-muted-foreground/75 tabular-nums">
                            ({ax.minValue}..{ax.maxValue})
                          </span>
                        </div>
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
                        className="h-1 w-full accent-[hsl(var(--primary))] cursor-pointer"
                      />
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          {/* Interactive OpenType Features Playground */}
          {sortedOtFeatures.length > 0 && (
            <div className="rounded-xl bg-background/50 p-3.5 space-y-2.5">
              <div className="flex items-center justify-between gap-2">
                <span className="text-[12px] font-semibold tracking-[-0.01em] text-foreground/85">
                  {t("inspector.otPlaygroundTitle")} ({sortedOtFeatures.length})
                </span>
                <div className="flex items-center gap-2">
                  {featureSettingsCss && (
                    <button
                      type="button"
                      onClick={() =>
                        void copyText(
                          "CSS",
                          `font-feature-settings: ${featureSettingsCss};`
                        )
                      }
                      className="text-[11.5px] text-muted-foreground hover:text-foreground"
                    >
                      {t("inspector.copyCss")}
                    </button>
                  )}
                  {activeOtEntries.length > 0 && (
                    <button
                      type="button"
                      onClick={() => setOtFeatures({})}
                      className="text-[11.5px] text-primary hover:underline"
                    >
                      {t("filter.reset")}
                    </button>
                  )}
                </div>
              </div>

              <div className="flex flex-wrap gap-1 max-h-28 overflow-y-auto pr-0.5">
                {sortedOtFeatures.map((tag) => {
                  const state = otFeatures[tag];
                  const label = getOtFeatureLabel(tag, locale.startsWith("en"));
                  return (
                    <button
                      key={tag}
                      type="button"
                      onClick={() => toggleOtFeature(tag)}
                      title={`${tag} · ${label} (${t("inspector.otToggleHint")})`}
                      className={cn(
                        "inline-flex items-center gap-1 rounded-md border px-1.5 py-0.5 font-mono text-[11px] transition-colors",
                        state === true
                          ? "border-emerald-500/60 bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 font-semibold"
                          : state === false
                            ? "border-rose-500/50 bg-rose-500/12 text-rose-700 dark:text-rose-300 line-through"
                            : "border-transparent bg-surface/80 text-muted-foreground hover:bg-accent hover:text-foreground"
                      )}
                    >
                      <span>{tag}</span>
                      {label !== tag && (
                        <span className="font-sans text-[10px] opacity-80">{label}</span>
                      )}
                      {state !== undefined && (
                        <span className="text-[9.5px] opacity-85">{state ? "ON" : "OFF"}</span>
                      )}
                    </button>
                  );
                })}
              </div>

              <div className="space-y-1.5 pt-0.5">
                <input
                  value={otSampleText}
                  onChange={(e) => setOtSampleText(e.target.value)}
                  className="h-6 w-full rounded-md bg-surface/75 px-2 text-[11px] text-muted-foreground focus:bg-background/90 focus:text-foreground focus:outline-none focus:ring-1 focus:ring-primary/30"
                />
                <div
                  className="rounded-lg bg-surface/65 px-2.5 py-2 text-[18px] leading-snug text-foreground break-all select-text"
                  style={{
                    fontFamily: cssFamily,
                    fontStyle: font.isItalic ? "italic" : "normal",
                    fontVariationSettings: variationCss,
                    fontFeatureSettings: featureSettingsCss,
                  }}
                >
                  {otSampleText || "fi fl 0123456789 1/2"}
                </div>
              </div>
            </div>
          )}

          {/* Waterfall Preview */}
          <div
            className={cn(
              "rounded-xl p-3.5 space-y-2 transition-all duration-200",
              previewUnloaded
                ? "bg-muted/65 grayscale opacity-65"
                : "bg-background/50"
            )}
          >
            <div className="text-[12px] font-semibold tracking-[-0.01em] text-foreground/85">
              {t("detail.waterfall")}
            </div>
            {WATERFALL_SIZES.map((sz) => (
              <div
                key={sz}
                className="flex items-baseline gap-2 pb-1 last:pb-0"
              >
                <span className="w-7 shrink-0 font-mono text-[12px] text-muted-foreground">
                  {sz}
                </span>
                <div
                  className={cn(
                    "flex-1 truncate select-text transition-colors duration-200",
                    previewUnloaded ? "text-muted-foreground/45" : "text-foreground"
                  )}
                  style={{
                    fontFamily: cssFamily,
                    fontSize: `${sz}px`,
                    fontStyle: font.isItalic ? "italic" : "normal",
                    fontVariationSettings: variationCss,
                    fontFeatureSettings: featureSettingsCss,
                  }}
                >
                  {t("detail.waterfallText")}
                </div>
              </div>
            ))}
          </div>

          {/* Built-in Windows / macOS default system font reference */}
          <SystemFontCard font={font} onQuickFilter={onQuickFilter} />

          {/* Built-in maoken.com license reference */}
          <LicenseReferenceCard font={font} />

          {/* Read-only Standard Classification (Normal users; curators edit below) */}
          {!curatorMode && (() => {
            const c = classifyFont(font);
            const interactive = Boolean(onQuickFilter);
            return (
              <div className="rounded-xl bg-background/50 p-3.5 space-y-2 text-xs">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[12px] font-semibold tracking-[-0.01em] text-foreground/85">
                    {t("detail.classificationTitle")}
                  </span>
                  {interactive && (
                    <span className="text-[11px] text-muted-foreground/75">
                      {t("detail.classificationClickHint")}
                    </span>
                  )}
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {c.style ? (
                    <button
                      type="button"
                      disabled={!interactive}
                      title={interactive ? t("detail.filterByStyle") : undefined}
                      onClick={() => onQuickFilter?.({ style: c.style! })}
                      className={cn(
                        "inline-flex items-center gap-1 rounded-md bg-primary/12 px-2 py-0.5 text-[11.5px] font-medium text-primary transition-colors",
                        interactive ? "hover:bg-primary/20 cursor-pointer" : "cursor-default"
                      )}
                    >
                      <span className="text-primary/70">{t("filter.styleLabel")}</span>
                      <span>{styleLabel(c.style, t)}</span>
                    </button>
                  ) : (
                    <span className="inline-flex items-center gap-1 rounded-md bg-surface/75 px-2 py-0.5 text-[11.5px] text-muted-foreground">
                      <span className="opacity-70">{t("filter.styleLabel")}</span>
                      <span>{t("filter.styleUnclassified")}</span>
                    </span>
                  )}

                  <button
                    type="button"
                    disabled={!interactive}
                    title={interactive ? t("detail.filterByBrand") : undefined}
                    onClick={() => onQuickFilter?.({ brand: c.brand })}
                    className={cn(
                      "inline-flex items-center gap-1 rounded-md bg-surface/75 px-2 py-0.5 text-[11.5px] text-foreground/90 transition-colors",
                      interactive ? "hover:bg-accent/80 cursor-pointer" : "cursor-default"
                    )}
                  >
                    <span className="text-muted-foreground">{t("filter.brandLabel")}</span>
                    <span>{t(BRAND_LABEL_KEYS[c.brand])}</span>
                  </button>

                  {c.scripts.map((sc) => (
                    <button
                      key={sc}
                      type="button"
                      disabled={!interactive}
                      title={interactive ? t("detail.filterByScript") : undefined}
                      onClick={() => onQuickFilter?.({ script: sc })}
                      className={cn(
                        "inline-flex items-center gap-1 rounded-md bg-surface/75 px-2 py-0.5 text-[11.5px] text-foreground/90 transition-colors",
                        interactive ? "hover:bg-accent/80 cursor-pointer" : "cursor-default"
                      )}
                    >
                      <span className="text-muted-foreground">{t("filter.scriptLabel")}</span>
                      <span>{t(SCRIPT_LABEL_KEYS[sc])}</span>
                    </button>
                  ))}
                </div>
              </div>
            );
          })()}

          {/* Commercial License Management */}
          {onUpdateLicense && (
            <div className="rounded-xl bg-background/50 p-3.5 space-y-2.5 text-xs">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-1.5 text-[12px] font-semibold tracking-[-0.01em] text-foreground/85">
                  <ShieldCheck className="h-3.5 w-3.5 text-primary" />
                  <span>{t("detail.licenseTitle")}</span>
                </div>
                <span
                  className={cn(
                    "rounded-md px-1.5 py-0.5 text-[11px] font-medium",
                    font.licenseManual || font.licenseSource === "manual"
                      ? "bg-emerald-500/15 text-emerald-600 dark:text-emerald-400"
                      : font.licenseSource === "ai"
                        ? "bg-violet-500/15 text-violet-600 dark:text-violet-400"
                        : font.licenseSource === "registry"
                          ? "bg-primary/15 text-primary"
                          : font.licenseSource === "folder"
                            ? "bg-sky-500/15 text-sky-600 dark:text-sky-400"
                            : "bg-muted text-muted-foreground"
                  )}
                >
                  {font.licenseManual || font.licenseSource === "manual"
                    ? t("license.sourceManual")
                    : font.licenseSource === "ai"
                      ? t("license.sourceAi")
                      : font.licenseSource === "registry"
                        ? t("license.sourceRegistry")
                        : font.licenseSource === "folder"
                          ? t("license.sourceFolder")
                          : t("license.sourceAuto")}
                </span>
              </div>

              <div className="flex flex-wrap gap-1.5">
                {(
                  [
                    {
                      value: "open_source" as LicenseTier,
                      label: t("license.openSource"),
                      activeCls: "bg-emerald-500/15 text-emerald-500 font-medium",
                    },
                    {
                      value: "free_commercial" as LicenseTier,
                      label: t("license.freeCommercial"),
                      activeCls: "bg-emerald-500/15 text-emerald-700 dark:text-emerald-400 font-medium",
                    },
                    {
                      value: "purchased" as LicenseTier,
                      label: t("license.purchased"),
                      activeCls: "bg-sky-500/15 text-sky-700 dark:text-sky-400 font-medium",
                    },
                    {
                      value: "system" as LicenseTier,
                      label: t("license.system"),
                      activeCls: "bg-teal-500/15 text-teal-700 dark:text-teal-400 font-medium",
                    },
                    {
                      value: "commercial_check" as LicenseTier,
                      label: t("license.check"),
                      activeCls: "bg-amber-500/15 text-amber-800 dark:text-amber-400 font-medium",
                    },
                    {
                      value: "restricted" as LicenseTier,
                      label: t("license.restricted"),
                      activeCls: "bg-rose-500/15 text-rose-700 dark:text-rose-400 font-medium",
                    },
                  ] as const
                ).map((opt) => {
                  const active = licTier === opt.value;
                  return (
                    <button
                      key={opt.value}
                      type="button"
                      title={t(licenseHintKey(opt.value))}
                      onClick={() => setLicTier(opt.value)}
                      className={cn(
                        "rounded-lg px-2.5 py-1 text-[12px] transition-colors",
                        active
                          ? opt.activeCls
                          : "bg-surface/75 text-muted-foreground hover:bg-accent/70 hover:text-foreground"
                      )}
                    >
                      {opt.label}
                    </button>
                  );
                })}
              </div>

              <div className="space-y-1.5">
                <input
                  value={licNote}
                  onChange={(e) => setLicNote(e.target.value)}
                  placeholder={t("detail.licenseNotePlaceholder")}
                  className="h-7 w-full rounded-lg bg-surface/75 px-2.5 text-xs text-foreground focus:bg-background/90 focus:ring-2 focus:ring-primary/25 focus:outline-none"
                />
                <div className="flex items-center gap-2">
                  <span className="shrink-0 text-[12px] text-muted-foreground">
                    {t("detail.licenseExpiresLabel")}
                  </span>
                  <input
                    type="date"
                    value={licExpires}
                    onChange={(e) => setLicExpires(e.target.value)}
                    className="h-7 flex-1 rounded-lg bg-surface/75 px-2.5 text-[12px] text-foreground focus:bg-background/90 focus:ring-2 focus:ring-primary/25 focus:outline-none"
                  />
                </div>
              </div>

              <div className="flex items-center gap-1.5">
                <Button
                  size="sm"
                  variant="ghost"
                  disabled={savingLic}
                  onClick={() => void handleSaveLicense(false)}
                  className="h-7 flex-1 bg-surface/80 text-[12px] text-foreground hover:bg-accent/80"
                >
                  {savingLic && <Loader2 className="h-3 w-3 animate-spin" />}
                  <span>{t("detail.licenseSaveOne")}</span>
                </Button>
                <Button
                  size="sm"
                  variant="ghost"
                  disabled={savingLic}
                  onClick={() => void handleSaveLicense(true)}
                  className="h-7 flex-1 bg-surface/75 text-[12px] text-muted-foreground hover:bg-accent/80 hover:text-foreground"
                >
                  <span>{t("detail.licenseSaveFamily")}</span>
                </Button>
              </div>

              {curatorMode && onCurateFonts && (
                <>
                  <div className="grid grid-cols-2 gap-1.5 pt-0.5">
                    <label className="space-y-1">
                      <span className="block text-[11px] text-muted-foreground">
                        {t("detail.styleLabel")}
                      </span>
                      <select
                        value={isCustomStyle(font.styleOverride) ? font.styleOverride : ""}
                        onChange={(e) => {
                          const v = e.target.value;
                          void onCurateFonts({
                            fontIds: [font.id],
                            applyToFamily: true,
                            ...(v
                              ? { styleOverride: v }
                              : { clearStyleOverride: true }),
                          });
                        }}
                        className="h-7 w-full rounded-lg bg-surface/75 px-2 text-[11.5px] text-foreground focus:outline-none focus:ring-2 focus:ring-primary/25"
                      >
                        <option value="">{t("filter.styleUnclassified")}</option>
                        {styleOptions.map((s) => (
                          <option key={s} value={s}>
                            {styleLabel(s, t)}
                          </option>
                        ))}
                        {isCustomStyle(font.styleOverride) &&
                          !styleOptions.includes(font.styleOverride as never) && (
                            <option value={font.styleOverride}>
                              {styleLabel(font.styleOverride, t)}
                            </option>
                          )}
                      </select>
                    </label>
                    <label className="space-y-1">
                      <span className="block text-[11px] text-muted-foreground">
                        {t("detail.brandLabel")}
                      </span>
                      <select
                        value={font.brandOverride || ""}
                        onChange={(e) => {
                          const v = e.target.value;
                          void onCurateFonts({
                            fontIds: [font.id],
                            applyToFamily: true,
                            ...(v
                              ? { brandOverride: v }
                              : { clearBrandOverride: true }),
                          });
                        }}
                        className="h-7 w-full rounded-lg bg-surface/75 px-2 text-[11.5px] text-foreground focus:outline-none focus:ring-2 focus:ring-primary/25"
                      >
                        <option value="">{t("detail.autoValue")}</option>
                        {BRAND_CATEGORIES.map((b) => (
                          <option key={b} value={b}>
                            {t(BRAND_LABEL_KEYS[b])}
                          </option>
                        ))}
                      </select>
                    </label>
                  </div>

                  <label className="block space-y-1 pt-0.5">
                    <span className="flex items-center justify-between text-[11px] text-muted-foreground">
                      <span>{t("filter.scriptLabel")}</span>
                      <span className="truncate font-normal text-foreground/75">
                        {formatScriptsLabel(classifyFont(font).scripts, t)}
                      </span>
                    </span>
                    <select
                      value={font.scriptOverride || ""}
                      onChange={(e) => {
                        const v = e.target.value;
                        void onCurateFonts({
                          fontIds: [font.id],
                          applyToFamily: true,
                          ...(v
                            ? { scriptOverride: v }
                            : { clearScriptOverride: true }),
                        });
                      }}
                      className="h-7 w-full rounded-lg bg-surface/75 px-2 text-[11.5px] text-foreground focus:outline-none focus:ring-2 focus:ring-primary/25"
                    >
                      <option value="">
                        {t("detail.autoValue")} ({formatScriptsLabel(classifyFont({ ...font, scriptOverride: null }).scripts, t)})
                      </option>
                      {SCRIPT_CATEGORIES.map((sc) => (
                        <option key={sc} value={sc}>
                          {t(SCRIPT_LABEL_KEYS[sc])}
                        </option>
                      ))}
                      <option value="zh_hans,zh_hant">
                        {t("filter.scriptZhHans")} / {t("filter.scriptZhHant")}
                      </option>
                    </select>
                  </label>
                </>
              )}

              {onCurateFonts &&
                (font.licenseManual ||
                  (font.licenseSource && font.licenseSource !== "auto")) && (
                  <button
                    type="button"
                    disabled={savingLic}
                    onClick={async () => {
                      setSavingLic(true);
                      try {
                        await onCurateFonts({
                          fontIds: [font.id],
                          applyToFamily: false,
                          resetLicenseToAuto: true,
                        });
                      } finally {
                        setSavingLic(false);
                      }
                    }}
                    className="w-full rounded-lg bg-surface/60 py-1 text-[11.5px] text-muted-foreground hover:bg-accent/70 hover:text-foreground transition-colors"
                  >
                    {t("detail.licenseResetAuto")}
                  </button>
                )}
            </div>
          )}

          {/* Tags */}
          <div className="rounded-xl bg-background/50 p-3.5 space-y-2.5">
            <div className="text-[12px] font-semibold tracking-[-0.01em] text-foreground/85">
              {t("detail.tagsTitle")}
            </div>
            {font.tags.length > 0 && (
              <div className="flex flex-wrap gap-1.5">
                {font.tags.map((tg) => (
                  <span
                    key={tg}
                    className="inline-flex items-center gap-1 rounded-md bg-surface/75 px-2 py-0.5 text-xs text-foreground"
                  >
                    <span>{tg}</span>
                    <button
                      type="button"
                      onClick={() =>
                        onUpdateTags(
                          font.id,
                          font.tags.filter((x) => x !== tg)
                        )
                      }
                      className="text-muted-foreground hover:text-destructive"
                    >
                      ×
                    </button>
                  </span>
                ))}
              </div>
            )}
            <div className="flex gap-1.5">
              <input
                value={tagInput}
                onChange={(e) => setTagInput(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") handleAddTag();
                }}
                placeholder={t("detail.tagsPlaceholder")}
                className="h-7 flex-1 rounded-lg bg-surface/75 px-2.5 text-xs text-foreground focus:bg-background/90 focus:ring-2 focus:ring-primary/25 focus:outline-none"
              />
              <Button
                size="sm"
                variant="ghost"
                onClick={handleAddTag}
                className="h-7 bg-surface/80 text-foreground hover:bg-accent/80"
              >
                {t("common.add")}
              </Button>
            </div>
          </div>

          {/* Collections */}
          {collections.length > 0 && (
            <div className="rounded-xl bg-background/50 p-3.5 space-y-2.5">
              <div className="text-[12px] font-semibold tracking-[-0.01em] text-foreground/85">
                {t("detail.collectionsTitle")}
              </div>
              <div className="flex flex-wrap gap-1.5">
                {collections.map((col) => {
                  const active = font.collectionIds.includes(col.id);
                  const dotColor = normalizeCollectionColor(col.color);
                  return (
                    <button
                      key={col.id}
                      type="button"
                      onClick={() => onToggleCollection(font.id, col.id, !active)}
                      className={cn(
                        "inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1 text-xs transition-colors",
                        active
                          ? "bg-primary/15 text-primary font-medium"
                          : "bg-surface/75 text-muted-foreground hover:bg-accent/70 hover:text-foreground"
                      )}
                    >
                      {dotColor ? (
                        <span
                          className="h-2.5 w-2.5 shrink-0 rounded-full"
                          style={{ backgroundColor: dotColor }}
                        />
                      ) : (
                        <Tag className="h-3 w-3 shrink-0" />
                      )}
                      <span>{col.name}</span>
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          {/* Quick Technical Metadata */}
          <div className="rounded-xl bg-background/50 p-3.5 space-y-2 text-xs">
            <div className="flex items-center justify-between">
              <span className="text-[12px] font-semibold tracking-[-0.01em] text-foreground/85">
                {t("detail.metaTitle")}
              </span>
              <button
                type="button"
                onClick={() => onChangeTab("internals")}
                className="text-[12px] text-primary hover:underline"
              >
                {t("inspector.viewFullInternals")} →
              </button>
            </div>

            <MetaRow
              label="PostScript"
              value={font.postscriptName}
              copyTitle={t("common.copy")}
              onCopy={() => copyText("PostScript", font.postscriptName)}
            />
            <MetaRow
              label="Family"
              value={font.familyZh ? `${font.familyZh} / ${font.familyEn}` : font.familyEn}
              copyTitle={t("common.copy")}
              onCopy={() => copyText("Family", font.familyZh || font.familyEn)}
            />
            <MetaRow label={t("detail.metaPinyin")} value={font.pinyinInitials || "-"} />
            <MetaRow
              label={t("detail.metaWeightFmt")}
              value={`${font.weightClass}${font.isItalic ? " Italic" : ""} · ${font.fileExt.toUpperCase()} · ${formatBytes(font.fileSize)}`}
            />

            <div className="pt-2">
              <div className="text-[12px] text-muted-foreground mb-1">
                {t("detail.localPath")}
              </div>
              <div className="flex items-center justify-between gap-2">
                <span className="truncate font-mono text-[12px] text-foreground/85 select-text">
                  {font.filePath}
                </span>
                {!font.filePath.startsWith("cloud://") &&
                  !font.filePath.startsWith("blob:") && (
                    <button
                      type="button"
                      onClick={() => revealInExplorer(font.filePath)}
                      title={t("detail.revealInFolder")}
                      className="shrink-0 rounded-md p-1 text-muted-foreground hover:bg-accent hover:text-foreground"
                    >
                      <FolderOpen className="h-3.5 w-3.5" />
                    </button>
                  )}
              </div>
            </div>
          </div>
        </div>
      ) : activeTab === "glyphs" ? (
        <div className="flex-1 overflow-y-auto px-4 py-3 space-y-3">
          <div className="relative">
            <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" />
            <input
              type="text"
              value={glyphSearch}
              onChange={(e) => setGlyphSearch(e.target.value)}
              placeholder={t("inspector.glyphSearch")}
              className="h-8 w-full rounded-lg bg-background/60 pl-8 pr-2.5 text-xs text-foreground placeholder:text-muted-foreground/70 focus:bg-background/90 focus:ring-2 focus:ring-primary/25 focus:outline-none"
            />
          </div>

          <div className="flex items-center justify-between text-[12px] text-muted-foreground">
            <span>
              {t("inspector.glyphTotal", {
                loaded: glyphs.length,
                total: glyphTotal,
              })}
            </span>
            <span className="truncate max-w-[160px]">{t("inspector.glyphClickLoupe")}</span>
          </div>

          {loadingGlyphs ? (
            <div className="flex items-center justify-center py-12 text-muted-foreground gap-2 text-xs">
              <Loader2 className="h-4 w-4 animate-spin text-primary" />
              <span>{t("common.loading")}</span>
            </div>
          ) : glyphError || glyphs.length === 0 ? (
            <div className="rounded-xl bg-background/50 p-4 text-center text-xs text-muted-foreground">
              {glyphError || t("inspector.glyphEmpty")}
            </div>
          ) : (
            <>
              <div className="grid grid-cols-5 gap-1.5">
                {glyphs.map((g) => (
                  <button
                    key={`${g.codepoint}-${g.glyphId}`}
                    type="button"
                    onClick={() => {
                      setLoupeGlyph(g.ch);
                      onChangeTab("overview");
                    }}
                    title={`U+${g.hex} · Glyph #${g.glyphId}`}
                    className={cn(
                      "flex flex-col items-center justify-center rounded-lg p-1.5 transition-colors",
                      loupeGlyph === g.ch
                        ? "bg-primary/15 text-primary"
                        : "bg-background/50 hover:bg-accent/70"
                    )}
                  >
                    <span
                      className={cn(
                        "text-[22px] leading-tight transition-colors duration-200",
                        cloudUnloaded ? "text-muted-foreground/45" : "text-foreground"
                      )}
                      style={{ fontFamily: cssFamily }}
                    >
                      {g.ch}
                    </span>
                    <span className="font-mono text-[12px] text-muted-foreground mt-0.5">
                      {g.hex}
                    </span>
                  </button>
                ))}
              </div>

              {glyphs.length < glyphTotal && (
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={handleLoadMoreGlyphs}
                  disabled={loadingMoreGlyphs}
                  className="w-full"
                >
                  {loadingMoreGlyphs ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin mr-1.5" />
                  ) : null}
                  <span>{t("inspector.glyphLoadMore")}</span>
                </Button>
              )}
            </>
          )}
        </div>
      ) : (
        /* Full Internal File Metadata Tab */
        <div className="flex-1 overflow-y-auto px-4 py-3 space-y-3 text-xs">
          {loadingInternals ? (
            <div className="flex items-center justify-center py-12 text-muted-foreground gap-2">
              <Loader2 className="h-4 w-4 animate-spin text-primary" />
              <span>{t("internals.loading")}</span>
            </div>
          ) : internalsError ? (
            <div className="rounded-xl bg-background/50 p-4 text-muted-foreground">
              {internalsError}
            </div>
          ) : internalInfo ? (
            <>
              <div className="rounded-xl bg-background/50 p-3.5 space-y-2">
                <div className="flex items-center justify-between">
                  <span className="text-[12px] font-semibold tracking-[-0.01em] text-foreground/85">
                    {t("internals.metricsTitle")}
                  </span>
                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={() =>
                      copyText("Internal JSON", JSON.stringify(internalInfo, null, 2))
                    }
                  >
                    <Copy className="h-3 w-3" />
                    <span>{t("internals.copyJson")}</span>
                  </Button>
                </div>

                <div className="space-y-1.5">
                  <MetaRow label="UPEM / Glyphs" value={`${internalInfo.unitsPerEm} · ${internalInfo.numberOfGlyphs} glyphs`} />
                  <MetaRow label="Faces (TTC)" value={`${internalInfo.faceCount}`} />
                  <MetaRow label="Ascender / Descender" value={`${internalInfo.ascender} / ${internalInfo.descender}`} />
                  <MetaRow label="Line Gap" value={`${internalInfo.lineGap}`} />
                  {internalInfo.capHeight != null && (
                    <MetaRow label="Cap / x-Height" value={`${internalInfo.capHeight} / ${internalInfo.xHeight ?? "-"}`} />
                  )}
                  <MetaRow label="BBox" value={`[${internalInfo.bbox.join(", ")}]`} />
                  <MetaRow label="Weight / Width" value={`${internalInfo.weightClass} / ${internalInfo.widthClass}`} />
                  <MetaRow
                    label={t("internals.flags")}
                    value={[
                      internalInfo.isRegular ? "Regular" : null,
                      internalInfo.isBold ? "Bold" : null,
                      internalInfo.isItalic ? "Italic" : null,
                      internalInfo.isMonospaced ? "Monospace" : "Proportional",
                      internalInfo.isVariable ? "Variable" : null,
                    ]
                      .filter(Boolean)
                      .join(" · ")}
                  />
                  {internalInfo.permissions && (
                    <MetaRow label={t("internals.embed")} value={internalInfo.permissions} />
                  )}
                  <MetaRow
                    label="SHA-256"
                    value={`${internalInfo.fileSha256.slice(0, 18)}…`}
                    copyTitle={t("common.copy")}
                    onCopy={() => copyText("SHA-256", internalInfo.fileSha256)}
                  />
                </div>
              </div>

              {internalInfo.axes.length > 0 && (
                <div className="rounded-xl bg-background/50 p-3.5 space-y-2">
                  <div className="text-[12px] font-semibold tracking-[-0.01em] text-foreground/85">
                    {t("internals.axesTitle")}
                  </div>
                  <div className="space-y-1.5">
                    {internalInfo.axes.map((ax) => (
                      <MetaRow
                        key={ax.tag}
                        label={ax.tag}
                        value={`${ax.minValue} .. ${ax.defaultValue} .. ${ax.maxValue}`}
                      />
                    ))}
                  </div>
                </div>
              )}

              {internalInfo.scripts.length > 0 && (
                <div className="rounded-xl bg-background/50 p-3.5 space-y-2">
                  <div className="text-[12px] font-semibold tracking-[-0.01em] text-foreground/85">
                    {t("internals.scriptsTitle")}
                  </div>
                  <div className="flex flex-wrap gap-1">
                    {internalInfo.scripts.map((sc) => (
                      <span
                        key={sc}
                        className="rounded-md bg-surface/75 px-1.5 py-0.5 text-[12px]"
                      >
                        {sc}
                      </span>
                    ))}
                  </div>
                </div>
              )}

              {internalInfo.opentypeFeatures.length > 0 && (
                <div className="rounded-xl bg-background/50 p-3.5 space-y-2">
                  <div className="text-[12px] font-semibold tracking-[-0.01em] text-foreground/85">
                    {t("internals.featuresTitle")} ({internalInfo.opentypeFeatures.length})
                  </div>
                  <div className="flex flex-wrap gap-1">
                    {internalInfo.opentypeFeatures.map((ft) => (
                      <span
                        key={ft}
                        className="rounded-md bg-surface/75 px-1.5 py-0.5 font-mono text-[12px] text-primary"
                      >
                        {ft}
                      </span>
                    ))}
                  </div>
                </div>
              )}

              {/* SFNT Tables */}
              <div className="rounded-xl bg-background/50 p-3.5 space-y-2">
                <div className="text-[12px] font-semibold tracking-[-0.01em] text-foreground/85">
                  {t("internals.tablesTitle")} ({internalInfo.tables.length})
                </div>
                <div className="grid grid-cols-2 gap-1.5">
                  {internalInfo.tables.map((tb) => (
                    <div
                      key={tb.tag}
                      className="flex items-center justify-between rounded-md bg-surface/75 px-2 py-1 font-mono text-[12px]"
                    >
                      <span className="font-semibold text-foreground">{tb.tag}</span>
                      <span className="text-muted-foreground">{formatBytes(tb.size)}</span>
                    </div>
                  ))}
                </div>
              </div>

              {/* Complete Name Table */}
              <div className="rounded-xl bg-background/50 p-3.5 space-y-2">
                <div className="text-[12px] font-semibold tracking-[-0.01em] text-foreground/85">
                  {t("internals.namesTitle")} ({internalInfo.names.length})
                </div>
                <div className="space-y-2.5">
                  {internalInfo.names.map((nm, idx) => (
                    <div
                      key={`${nm.nameId}-${nm.platform}-${nm.languageId}-${idx}`}
                      className="pb-1 last:pb-0"
                    >
                      <div className="flex items-center justify-between text-[12px] text-muted-foreground">
                        <span>
                          #{nm.nameId} {nm.label}
                        </span>
                        <span className="font-mono">
                          {nm.platform} · {nm.language}
                        </span>
                      </div>
                      <div className="mt-0.5 text-[12px] text-foreground break-all select-text">
                        {nm.value}
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            </>
          ) : null}
        </div>
      )}

      {/* Fixed Bottom Primary Actions (pinned across all tabs) */}
      <div className="shrink-0 bg-surface px-4 py-3 flex items-center gap-1.5">
        <Button
          size="icon"
          variant="ghost"
          onClick={() => onToggleFavorite(font)}
          title={
            font.isFavorite ? t("card.unfavoriteTooltip") : t("card.favoriteTooltip")
          }
          className="h-8 w-8 shrink-0 bg-background/60 hover:bg-accent/80"
        >
          <Star
            className={cn(
              "h-3.5 w-3.5",
              font.isFavorite && "fill-current text-foreground"
            )}
          />
        </Button>

        {(font.filePath.startsWith("cloud://") ||
          (font.sourceType !== "public" &&
            (canUploadPrivate || font.cloudSynced))) && (
          <Button
            size="icon"
            variant="ghost"
            onClick={() => onSyncSingleFont(font)}
            title={
              isPublicDownloadBlocked(font)
                ? t("ref.getElsewhereTooltip")
                : font.filePath.startsWith("cloud://")
                ? t("card.cloudDownloadTooltip")
                : t("card.cloudUploadTooltip")
            }
            className="h-8 w-8 shrink-0 bg-background/60 hover:bg-accent/80"
          >
            {isPublicDownloadBlocked(font) ? (
              <ExternalLink className="h-3.5 w-3.5" />
            ) : font.filePath.startsWith("cloud://") ? (
              <CloudDownload className="h-3.5 w-3.5" />
            ) : font.cloudSynced ? (
              <Cloud className="h-3.5 w-3.5 text-foreground" />
            ) : (
              <CloudUpload className="h-3.5 w-3.5" />
            )}
          </Button>
        )}

        {font.isInstalled ? (
          <span
            title={
              font.sourceType === "folder"
                ? t("card.installedShortcutTooltip")
                : t("card.installedPermanentTooltip")
            }
            className="inline-flex h-8 shrink-0 items-center gap-1.5 rounded-md bg-emerald-500/12 px-2.5 text-xs font-medium text-emerald-600 dark:text-emerald-400"
          >
            <CheckCircle2 className="h-3.5 w-3.5 shrink-0" />
            <span>{t("detail.installed")}</span>
          </span>
        ) : (
          <Button
            size="sm"
            variant="ghost"
            onClick={() => onToggleActivate(font)}
            className={cn(
              "h-8 shrink-0 px-2.5",
              font.isActivated
                ? "bg-emerald-500/15 text-emerald-600 dark:text-emerald-400 hover:bg-emerald-500/20"
                : "bg-background/60 text-foreground hover:bg-accent/80"
            )}
          >
            {font.isActivated ? (
              <>
                <CheckCircle2 className="h-3.5 w-3.5 shrink-0" />
                <span>{t("detail.activated")}</span>
              </>
            ) : (
              <>
                <Power className="h-3.5 w-3.5 shrink-0" />
                <span>{t("detail.activateBtn")}</span>
              </>
            )}
          </Button>
        )}

        <Button
          size="sm"
          onClick={() => onApply(font)}
          title={
            targetDisplay.isKnown
              ? t("detail.applyToApp", { app: targetDisplay.label })
              : t("detail.applyBtn")
          }
          className="h-8 flex-1 min-w-0 px-3"
        >
          {targetDisplay.isKnown ? (
            <TargetAppIcon kind={targetDisplay.kind} className="h-4 w-4 shrink-0" />
          ) : (
            <Send className="h-3.5 w-3.5 shrink-0" />
          )}
          <span className="truncate">{t("detail.applyFontShort")}</span>
        </Button>
      </div>
    </aside>
  );
};

const MetaRow: React.FC<{
  label: string;
  value: string;
  copyTitle?: string;
  onCopy?: () => void;
}> = ({ label, value, copyTitle, onCopy }) => (
  <div className="flex items-center justify-between gap-2">
    <span className="shrink-0 text-muted-foreground">{label}</span>
    <div className="flex items-center gap-1 min-w-0">
      <span className="truncate font-mono text-[12px] text-foreground select-text">
        {value}
      </span>
      {onCopy && (
        <button
          type="button"
          onClick={onCopy}
          title={copyTitle}
          className="shrink-0 rounded p-0.5 text-muted-foreground hover:bg-accent hover:text-foreground"
        >
          <Copy className="h-3 w-3" />
        </button>
      )}
    </div>
  </div>
);
