import React, {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { useVirtualizer } from "@tanstack/react-virtual";
import {
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  CloudDownload,
  ExternalLink,
  CloudUpload,
  Columns2,
  Copy,
  EyeOff,
  Loader2,
  RotateCcw,
  Send,
  SlidersHorizontal,
  Sparkles,
  Star,
} from "lucide-react";
import { isPublicDownloadBlocked } from "../lib/licenseReference";
import { classifyFont, formatSystemOsBadge } from "../lib/fontClassifier";
import type { FontRecord, FontViewMode, TargetAppInfo, WatchedFolder } from "../types";
import {
  acquireFontFace,
  canUsePreviewSubset,
  getCachedFontFaceState,
  isCloudFont,
  isCloudPreviewUnloaded,
  isPreviewUnloaded,
  type FontFaceLoadMode,
  type FontFaceLoadResult,
} from "../lib/fontLoader";
import { resolveTargetAppDisplay, TargetAppIcon } from "./FontToolbar";
import type { LoupePointer } from "./FontLoupeOverlay";
import { useI18n } from "../lib/i18n";
import { licenseHintKey } from "../lib/licenseHint";
import { armFontDrag } from "../lib/fontDrag";
import { cancelSearchOverviewHover } from "../lib/searchOverview";
import { SearchOverviewTriggerButton } from "./SearchOverviewTriggerButton";
import { HighlightText } from "./HighlightText";
import { cn } from "../lib/utils";

export type FontNameDisplayMode =
  | "display"
  | "family_zh"
  | "family_en"
  | "postscript"
  | "full_name"
  | "file_name"
  | "hidden";

const CARD_NAME_MODE_KEY = "shibafont_card_name_mode";

function loadCardNameMode(): FontNameDisplayMode {
  try {
    const raw = window.localStorage.getItem(CARD_NAME_MODE_KEY);
    if (
      raw === "display" ||
      raw === "family_zh" ||
      raw === "family_en" ||
      raw === "postscript" ||
      raw === "full_name" ||
      raw === "file_name" ||
      raw === "hidden"
    ) {
      return raw;
    }
  } catch {
    /* ignore storage errors */
  }
  return "display";
}

function resolveCardFontName(
  font: FontRecord,
  mode: FontNameDisplayMode,
  locale: string
): string {
  const defaultName = locale.startsWith("en")
    ? font.familyEn || font.displayName
    : font.displayName;
  switch (mode) {
    case "family_zh":
      return font.familyZh?.trim() || defaultName;
    case "family_en":
      return font.familyEn?.trim() || defaultName;
    case "postscript":
      return font.postscriptName?.trim() || defaultName;
    case "full_name":
      return font.fullName?.trim() || defaultName;
    case "file_name":
      return font.fileName?.trim() || defaultName;
    case "hidden":
      return "";
    default:
      return defaultName;
  }
}

interface FontListProps {
  fonts: FontRecord[];
  folders: WatchedFolder[];
  viewMode: FontViewMode;
  miniMode: boolean;
  groupByFamily?: boolean;
  previewText: string;
  previewSize: number;
  searchQuery?: string;
  apiBaseUrl: string | null;
  selectedFontId: string | null;
  selectedFontIds?: string[];
  clickToApply: boolean;
  applyingState?: {
    fontId: string;
    stage: "downloading" | "activating" | "applying" | "done";
  } | null;
  magnifierMode?: boolean;
  canUploadPrivate?: boolean;
  targetApp?: TargetAppInfo;
  targetMode?: string;
  onSelectFont: (font: FontRecord) => void;
  onSelectFonts?: (ids: string[], primaryId: string | null) => void;
  onAiCheckCopyright?: (fonts: FontRecord[]) => void;
  onBatchSetLicense?: (
    fonts: FontRecord[],
    tier: import("../types").LicenseTier | "reset_auto"
  ) => void;
  onSyncSelectedFonts?: (fonts: FontRecord[]) => void;
  onOpenDetail: (font: FontRecord) => void;
  onApplyFont: (font: FontRecord) => void;
  onCopyFontName?: (font: FontRecord, name: string) => void;
  onToggleActivate: (font: FontRecord) => void;
  onToggleFavorite: (font: FontRecord) => void;
  onSyncSingleFont: (font: FontRecord) => void;
  compareIds?: string[];
  onToggleCompare?: (fontId: string) => void;
  familyExpandCmd?: { expand: boolean; seq: number } | null;
  onHoverFont?: (font: FontRecord | null, pointer?: LoupePointer | null) => void;
  onContextMenuFont?: (font: FontRecord, e: React.MouseEvent) => void;
  /** Fonts dropped onto a sidebar collection. Cards are draggable only when set. */
  onAddFontsToCollection?: (collectionId: string, fonts: FontRecord[]) => void;
  onCopyFontsToFolder?: (
    folderId: string,
    targetDir: string,
    folderName: string,
    fonts: FontRecord[]
  ) => void;
  /** Search icon on cards: in-app search window, or the browser with Ctrl/⌘. */
  onWebSearchFont?: (font: FontRecord, e: React.MouseEvent) => void;
  /** Optional hover AI overview preview when enabled in settings. */
  onHoverSearchFont?: (font: FontRecord, rect: DOMRect) => void;
  /** Scroll view only: whether the toolbar is hidden (scrolling down) or shown. */
  toolbarHidden?: boolean;
  onToolbarHiddenChange?: (hidden: boolean) => void;
  /** Number of active auto-filters, used to offer a one-click reset button in empty state. */
  activeFilterCount?: number;
  onResetFilters?: () => void;
}

/** Toolbar auto-hide (scroll view): px of scrollTop / scroll distance, and ms. */
const TOOLBAR_HIDE_AFTER = 80; // never hide while this close to the top
const TOOLBAR_SHOW_NEAR_TOP = 12; // always show this close to the top
const TOOLBAR_DIRECTION_THRESHOLD = 24; // scroll this far in one direction to toggle
const TOOLBAR_SETTLE_MS = 350; // ignore layout-driven scrolls while it animates

const VF_AXIS_ORDER: Record<string, number> = {
  wght: 0,
  wdth: 1,
  opsz: 2,
  slnt: 3,
  ital: 4,
  GRAD: 5,
};

const VF_AXIS_LABEL_ZH: Record<string, string> = {
  wght: "字重",
  wdth: "字宽",
  opsz: "字号",
  slnt: "倾斜",
  ital: "斜体",
  GRAD: "微调",
};

const VF_AXIS_LABEL_EN: Record<string, string> = {
  wght: "Weight",
  wdth: "Width",
  opsz: "Optical",
  slnt: "Slant",
  ital: "Italic",
  GRAD: "Grade",
};

function weightLabel(weight: number): string {
  if (weight <= 200) return "Thin";
  if (weight <= 300) return "Light";
  if (weight <= 400) return "Regular";
  if (weight <= 500) return "Medium";
  if (weight <= 600) return "SemiBold";
  if (weight <= 700) return "Bold";
  if (weight <= 800) return "ExtraBold";
  return "Black";
}

function getFamilyGroupKey(font: FontRecord): string {
  return (font.familyZh || font.familyEn || font.displayName)
    .trim()
    .toLowerCase();
}

interface FamilyGroup {
  key: string;
  fonts: FontRecord[];
}

type VirtualRowItem =
  | { kind: "single"; font: FontRecord; nested?: boolean }
  | { kind: "familyHeader"; group: FamilyGroup };

function resolveSystemOsBadge(
  font: FontRecord,
  t: (key: string) => string,
  locale: string
): { label: string; cls: string; title: string } | null {
  const label = formatSystemOsBadge(font);
  const sf = font.systemFont;
  if (!label || !sf) return null;
  const note = locale.startsWith("en") ? sf.noteEn : sf.noteZh;
  const statusLine = sf.crossPlatformMismatch
    ? t("sysFont.statusCrossPlatform")
    : sf.commercialPolicy === "open_source"
      ? t("sysFont.statusOpenSource")
      : sf.commercialOnCurrentOs
        ? t("sysFont.statusOsCommercial")
        : t("sysFont.statusRestricted");
  const cls = sf.crossPlatformMismatch
    ? "bg-amber-500/14 font-medium text-amber-800 dark:bg-amber-500/15 dark:text-amber-300"
    : sf.commercialPolicy === "open_source" || sf.commercialOnCurrentOs
      ? "bg-muted/70 font-medium text-foreground/75"
      : "bg-muted/45 font-normal text-muted-foreground/75";
  return {
    label,
    cls,
    title: [`${t("sysFont.title")} (${label}) · ${statusLine}`, note]
      .filter(Boolean)
      .join("\n"),
  };
}

function resolveLicenseBadge(
  tier: string,
  t: (key: string) => string
): { label: string; cls: string } {
  switch (tier) {
    case "open_source":
      return {
        label: t("license.openSource"),
        cls: "bg-emerald-500/12 font-medium text-emerald-700 dark:bg-emerald-500/15 dark:text-emerald-400",
      };
    case "free_commercial":
      return {
        label: t("license.freeCommercial"),
        cls: "bg-emerald-500/12 font-medium text-emerald-700 dark:bg-emerald-500/15 dark:text-emerald-400",
      };
    case "purchased":
      return {
        label: t("license.purchased"),
        cls: "bg-sky-500/12 font-medium text-sky-700 dark:bg-sky-500/15 dark:text-sky-400",
      };
    case "system":
      return {
        label: t("license.system"),
        cls: "bg-teal-500/12 font-medium text-teal-700 dark:bg-teal-500/15 dark:text-teal-400",
      };
    // Unverified / restricted tiers stay subtly muted so they don't overpower font names.
    case "restricted":
      return {
        label: t("license.restricted"),
        cls: "bg-muted/35 font-normal text-muted-foreground/55 transition-colors group-hover:text-muted-foreground/75",
      };
    default:
      return {
        label: t("license.check"),
        cls: "bg-muted/35 font-normal text-muted-foreground/50 transition-colors group-hover:text-muted-foreground/75",
      };
  }
}

/** Paged view geometry; keep in sync with the scroller's `py-2.5` and the grid's `gap-2.5`. */
const PAGED_PAD_Y = 20;
const PAGED_PAD_X = 32;
const PAGED_GAP = 10;
/** Auto columns: one column until the list is wide enough for two cards this wide. */
const PAGED_AUTO_MIN_COL_WIDTH = 720;
const PAGED_MAX_COLS = 4;
const PAGED_COLS_KEY = "shibafont_paged_cols";

function readPagedColsPref(): "auto" | number {
  try {
    const n = Number(window.localStorage.getItem(PAGED_COLS_KEY));
    return Number.isInteger(n) && n >= 1 && n <= PAGED_MAX_COLS ? n : "auto";
  } catch {
    return "auto";
  }
}

interface FontActivationSwitchProps {
  font: FontRecord;
  onToggle: (font: FontRecord) => void;
  compact?: boolean;
}

const FontActivationSwitch: React.FC<FontActivationSwitchProps> = ({
  font,
  onToggle,
  compact = false,
}) => {
  const { t } = useI18n();

  if (font.isInstalled) {
    const tip =
      font.sourceType === "folder"
        ? t("card.installedShortcutTooltip")
        : t("card.installedPermanentTooltip");
    return (
      <span
        role="status"
        aria-label={tip}
        title={tip}
        onClick={(e) => e.stopPropagation()}
        className={cn(
          "relative inline-flex shrink-0 cursor-default items-center rounded-full bg-emerald-500/18 ring-1 ring-inset ring-emerald-500/35",
          compact ? "h-3.5 w-6" : "h-4 w-7"
        )}
      >
        <span
          className={cn(
            "pointer-events-none inline-flex items-center justify-center rounded-full bg-emerald-500 text-white shadow-sm",
            compact ? "h-2.5 w-2.5 translate-x-[12px]" : "h-3 w-3 translate-x-[14px]"
          )}
        >
          <Check className={cn("stroke-[3]", compact ? "h-1.5 w-1.5" : "h-2 w-2")} />
        </span>
      </span>
    );
  }

  if (isPublicDownloadBlocked(font)) {
    return null;
  }

  const tip = font.isActivated ? t("card.deactivateTooltip") : t("card.activateTooltip");
  return (
    <button
      type="button"
      role="switch"
      aria-checked={font.isActivated}
      aria-label={tip}
      title={tip}
      onClick={(e) => {
        e.stopPropagation();
        onToggle(font);
      }}
      className={cn(
        "relative inline-flex shrink-0 items-center rounded-full transition-colors duration-150 focus:outline-none focus-visible:ring-1 focus-visible:ring-primary",
        compact ? "h-3.5 w-6" : "h-4 w-7",
        font.isActivated
          ? "bg-emerald-500 hover:bg-emerald-500/90"
          : "bg-muted-foreground/15 ring-1 ring-inset ring-border/75 hover:bg-muted-foreground/25"
      )}
    >
      <span
        className={cn(
          "pointer-events-none inline-block rounded-full transition-all duration-150",
          font.isActivated
            ? "bg-white shadow-sm"
            : "bg-muted-foreground/45 shadow-none group-hover:bg-muted-foreground/65",
          compact
            ? font.isActivated
              ? "h-2.5 w-2.5 translate-x-[12px]"
              : "h-2.5 w-2.5 translate-x-[2px]"
            : font.isActivated
              ? "h-3 w-3 translate-x-[14px]"
              : "h-3 w-3 translate-x-[2px]"
        )}
      />
    </button>
  );
};

interface FontCardProps {
  font: FontRecord;
  folderName?: string;
  miniMode: boolean;
  isGrid?: boolean;
  previewText: string;
  previewSize: number;
  searchQuery?: string;
  apiBaseUrl: string | null;
  selected: boolean;
  applyStage?: "downloading" | "activating" | "applying" | "done" | null;
  magnifierMode?: boolean;
  canUploadPrivate?: boolean;
  familyVariants?: FontRecord[];
  targetApp?: TargetAppInfo;
  targetMode?: string;
  clickToApply?: boolean;
  expanded?: boolean;
  nested?: boolean;
  /** Paged mode: the card is stretched to an equal grid row; centre the specimen in it. */
  fill?: boolean;
  onToggleExpand?: () => void;
  onSelectVariant?: (variant: FontRecord) => void;
  onCardClick: (font: FontRecord, e: React.MouseEvent) => void;
  onOpenDetail: (font: FontRecord) => void;
  onApplyFont: (font: FontRecord) => void;
  onCopyFontName?: (font: FontRecord, name: string) => void;
  onToggleActivate: (font: FontRecord) => void;
  onToggleFavorite: (font: FontRecord) => void;
  onSyncSingleFont: (font: FontRecord) => void;
  isCompared?: boolean;
  onToggleCompare?: (fontId: string) => void;
  onHover?: (font: FontRecord | null, pointer?: LoupePointer | null) => void;
  onContextMenu?: (font: FontRecord, e: React.MouseEvent) => void;
  nameDisplayMode?: FontNameDisplayMode;
  onNameContextMenu?: (font: FontRecord, e: React.MouseEvent) => void;
  /** Mousedown on the card body: may become a drag onto a collection. */
  onDragArm?: (font: FontRecord, e: React.MouseEvent, familyVariants?: FontRecord[]) => void;
  /** Hover search icon: in-app search window, or the browser with Ctrl/⌘. */
  onWebSearch?: (font: FontRecord, e: React.MouseEvent) => void;
  onHoverSearch?: (font: FontRecord, rect: DOMRect) => void;
}

const FontCard: React.FC<FontCardProps> = React.memo(
  ({
    font,
    folderName,
    miniMode,
    isGrid = false,
    previewText,
    previewSize,
    searchQuery,
    apiBaseUrl,
    selected,
    applyStage,
    magnifierMode,
    familyVariants,
    expanded,
    nested,
    fill = false,
    onToggleExpand,
    onSelectVariant,
    onCardClick,
    onApplyFont,
    targetApp,
    targetMode,
    clickToApply = false,
    onCopyFontName,
    onToggleActivate,
    onToggleFavorite,
    onSyncSingleFont,
    isCompared = false,
    onToggleCompare,
    onHover,
    onContextMenu,
    nameDisplayMode = "display",
    onNameContextMenu,
    onDragArm,
    onWebSearch,
    onHoverSearch,
  }) => {
    const { t, locale } = useI18n();
    const defaultPrimaryName =
      locale.startsWith("en") ? font.familyEn || font.displayName : font.displayName;
    const primaryName = resolveCardFontName(font, nameDisplayMode, locale);
    const displaySpecimen = previewText.trim() || defaultPrimaryName;
    const cardAxes = useMemo(() => {
      const list = font.variableAxes || [];
      if (list.length === 0) return [];
      return [...list].sort(
        (a, b) => (VF_AXIS_ORDER[a.tag] ?? 99) - (VF_AXIS_ORDER[b.tag] ?? 99)
      );
    }, [font.variableAxes]);
    const [vfExpanded, setVfExpanded] = useState(true);
    const [axisValues, setAxisValues] = useState<Record<string, number>>(() => {
      const init: Record<string, number> = {};
      for (const ax of font.variableAxes || []) init[ax.tag] = ax.defaultValue;
      return init;
    });
    useEffect(() => {
      const init: Record<string, number> = {};
      for (const ax of font.variableAxes || []) init[ax.tag] = ax.defaultValue;
      setAxisValues(init);
    }, [font.id, font.variableAxes]);

    const isAxisModified = cardAxes.some(
      (ax) => axisValues[ax.tag] !== undefined && axisValues[ax.tag] !== ax.defaultValue
    );
    const variationCss =
      font.isVariable && cardAxes.length > 0
        ? cardAxes
            .map((ax) => `"${ax.tag}" ${axisValues[ax.tag] ?? ax.defaultValue}`)
            .join(", ")
        : undefined;
    const desiredMode: FontFaceLoadMode =
      font.isVariable
        ? "full"
        : canUsePreviewSubset(font, displaySpecimen)
          ? "preview"
          : "full";
    const dwellMs =
      isCloudFont(font) &&
      font.filePath.startsWith("cloud://") &&
      !font.isInstalled &&
      !font.isActivated
        ? 160
        : 0;

    const [faceEntry, setFaceEntry] = useState<{
      fontId: string;
      mode: FontFaceLoadMode;
      state: FontFaceLoadResult;
    }>(() => ({
      fontId: font.id,
      mode: desiredMode,
      state: getCachedFontFaceState(font, desiredMode),
    }));
    const faceState =
      faceEntry.fontId === font.id && faceEntry.mode === desiredMode
        ? faceEntry.state
        : getCachedFontFaceState(font, desiredMode);
    const [copied, setCopied] = useState(false);
    const specimenRef = useRef<HTMLDivElement>(null);
    const copyTimerRef = useRef<number | null>(null);

    useEffect(() => {
      return () => {
        if (copyTimerRef.current !== null) {
          window.clearTimeout(copyTimerRef.current);
        }
      };
    }, []);

    useEffect(() => {
      const initial = getCachedFontFaceState(font, desiredMode);
      if (initial.status === "loaded") {
        setFaceEntry({ fontId: font.id, mode: desiredMode, state: initial });
        return;
      }
      const canAttempt = Boolean(apiBaseUrl) || font.filePath.startsWith("blob:");
      setFaceEntry({
        fontId: font.id,
        mode: desiredMode,
        state:
          canAttempt && initial.status === "idle" && dwellMs === 0
            ? { ...initial, status: "loading" }
            : initial,
      });
      let cancelled = false;
      const handle = acquireFontFace(font, apiBaseUrl, {
        mode: desiredMode,
        dwellMs,
      });
      handle.promise.then((res) => {
        if (!cancelled) {
          setFaceEntry({ fontId: font.id, mode: desiredMode, state: res });
        }
      });
      return () => {
        cancelled = true;
        handle.cancel();
      };
    }, [font, apiBaseUrl, desiredMode, dwellMs]);

    const cloudUnloaded = isCloudPreviewUnloaded(font, faceState.status);
    const previewUnloaded = isPreviewUnloaded(font, faceState.status);
    const targetDisplay = resolveTargetAppDisplay(targetApp, targetMode);
    const licenseBadge = resolveLicenseBadge(font.licenseTier, t);
    const sysOsBadge = resolveSystemOsBadge(font, t, locale);

    const isCloudLibraryFont = font.sourceType === "public" || font.sourceType === "cloud";
    const sourceBadge =
      font.sourceType === "system"
        ? t("card.sourceSystem")
        : font.sourceType === "cloud"
          ? t("card.sourceCloud")
          : font.sourceType === "public"
            ? t("card.sourcePublic")
            : folderName || t("card.sourceFolder");

    const secondaryName =
      locale.startsWith("en")
        ? font.familyZh && font.familyZh !== font.familyEn
          ? font.familyZh
          : ""
        : font.familyZh && font.familyEn && font.familyZh !== font.familyEn
          ? font.familyEn
          : "";

    const effectiveSize = miniMode ? Math.min(previewSize, 24) : previewSize;

    const handleCopyName = () => {
      if (onCopyFontName) {
        onCopyFontName(font, primaryName);
      } else {
        navigator.clipboard.writeText(primaryName).catch(() => {});
      }
      setCopied(true);
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
      copyTimerRef.current = window.setTimeout(() => {
        setCopied(false);
        copyTimerRef.current = null;
      }, 1200);
    };

    const buildPointer = (e: React.MouseEvent): LoupePointer => {
      const el = specimenRef.current;
      const specRect = el?.getBoundingClientRect();
      if (!el || !specRect) {
        return { x: e.clientX, y: e.clientY, onText: false };
      }
      // Bounds of the rendered glyph run itself (not the padded/ellipsis box), so the
      // loupe only opens over actual letterforms.
      let textRect: DOMRect = specRect;
      try {
        const range = document.createRange();
        range.selectNodeContents(el);
        const r = range.getBoundingClientRect();
        if (r.width > 0 && r.height > 0) textRect = r;
      } catch {
        /* keep specimen box */
      }
      const pad = 4;
      const onText =
        e.clientX >= textRect.left - pad &&
        e.clientX <= Math.min(textRect.right, specRect.right) + pad &&
        e.clientY >= specRect.top &&
        e.clientY <= specRect.bottom;
      return {
        x: e.clientX,
        y: e.clientY,
        relX: e.clientX - specRect.left,
        relY: e.clientY - specRect.top,
        specimenWidth: specRect.width,
        specimenHeight: specRect.height,
        fontSize: effectiveSize,
        onText,
      };
    };

    const isMultiFamily = Boolean(familyVariants && familyVariants.length > 1);
    const variableVariantInGroup = familyVariants?.find((v) => v.isVariable);
    const hasVariableInGroup = font.isVariable || Boolean(variableVariantInGroup);
    const showInlineVfControls = Boolean(
      font.isVariable && cardAxes.length > 0 && !miniMode && vfExpanded
    );
    const vfLacksCjkForSpecimen = useMemo(() => {
      if (!showInlineVfControls) return false;
      if (!/[\u4e00-\u9fff]/.test(displaySpecimen)) return false;
      const scripts = classifyFont(font).scripts;
      return !scripts.some(
        (s) => s === "zh_hans" || s === "zh_hant" || s === "ja" || s === "ko"
      );
    }, [showInlineVfControls, displaySpecimen, font]);
    const showInlineVariants = Boolean(isMultiFamily && !miniMode && onSelectVariant);
    const visibleVariants = showInlineVariants ? familyVariants!.slice(0, 7) : [];
    const variantLabelCounts = new Map<string, number>();
    for (const v of visibleVariants) {
      const base = (v.subfamily || weightLabel(v.weightClass)).trim();
      variantLabelCounts.set(base, (variantLabelCounts.get(base) ?? 0) + 1);
    }
    const variantLabelSeen = new Map<string, number>();
    const disambiguatedVariants = visibleVariants.map((v) => {
      const base = (v.subfamily || weightLabel(v.weightClass)).trim();
      const dupCount = variantLabelCounts.get(base) ?? 0;
      if (dupCount <= 1) return { font: v, label: base };
      const idx = (variantLabelSeen.get(base) ?? 0) + 1;
      variantLabelSeen.set(base, idx);
      if (v.isItalic && !/italic|oblique/i.test(base)) {
        return { font: v, label: `${base} Italic` };
      }
      const ext = v.fileExt ? v.fileExt.toUpperCase() : "";
      return { font: v, label: ext ? `${base} · ${ext}` : `${base} ${idx}` };
    });

    return (
      <div
        onClick={(e) => onCardClick(font, e)}
        onMouseDown={(e) => {
          if (e.button !== 0 || !onDragArm) return;
          const target = e.target as HTMLElement;
          if (target.closest("button, a, input, select, textarea, [contenteditable='true']")) {
            return;
          }
          onDragArm(font, e, familyVariants);
        }}
        onMouseEnter={(e) => onHover?.(font, buildPointer(e))}
        onMouseMove={(e) => {
          if (magnifierMode) onHover?.(font, buildPointer(e));
        }}
        onMouseLeave={() => onHover?.(null, null)}
        onContextMenu={(e) => {
          if (onContextMenu) {
            e.preventDefault();
            onContextMenu(font, e);
          }
        }}
        className={cn(
          "group relative flex min-w-0 flex-col justify-between overflow-hidden rounded-xl transition-all duration-200",
          "cursor-pointer",
          miniMode ? "px-3 py-2.5" : "px-4 py-3",
          nested && "ml-4",
          previewUnloaded
            ? selected
              ? "bg-muted/75 ring-1 ring-muted-foreground/30 grayscale opacity-70 shadow-none"
              : "bg-muted/65 grayscale opacity-60 shadow-none hover:bg-muted/80"
            : selected
              ? "bg-primary/[0.10] ring-1 ring-primary/35 shadow-card-hover"
              : nested
                ? "bg-card/75 shadow-card-rest hover:bg-surface-elevated hover:shadow-card-hover"
                : "bg-card shadow-card-rest hover:bg-surface-elevated hover:shadow-card-hover"
        )}
      >
        {/* Top Metadata Row */}
        <div className={cn("flex items-center justify-between gap-2 min-w-0", fill && "mb-1.5")}>
          <div className="flex items-center gap-1.5 min-w-0 flex-1 overflow-hidden">
            {isMultiFamily && onToggleExpand && (
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  onToggleExpand();
                }}
                title={expanded ? t("family.collapse") : t("family.expand")}
                className="inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-md text-muted-foreground/75 hover:bg-muted/80 hover:text-foreground transition-colors"
              >
                {expanded ? (
                  <ChevronDown className="h-3.5 w-3.5" />
                ) : (
                  <ChevronRight className="h-3.5 w-3.5" />
                )}
              </button>
            )}

            {nameDisplayMode === "hidden" ? (
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  onNameContextMenu?.(font, e);
                }}
                onContextMenu={(e) => {
                  if (!onNameContextMenu) return;
                  e.preventDefault();
                  e.stopPropagation();
                  onNameContextMenu(font, e);
                }}
                title={t("card.nameHiddenHint")}
                aria-label={t("card.nameHiddenHint")}
                className="inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-md text-muted-foreground/50 opacity-0 transition-opacity hover:bg-muted/80 hover:text-foreground group-hover:opacity-100"
              >
                <EyeOff className="h-3 w-3" />
              </button>
            ) : (
              <span
                title={primaryName}
                onContextMenu={(e) => {
                  if (!onNameContextMenu) return;
                  e.preventDefault();
                  e.stopPropagation();
                  onNameContextMenu(font, e);
                }}
                className="min-w-0 truncate text-[13.5px] font-medium text-foreground/75 transition-colors hover:text-foreground hover:underline underline-offset-[3px] decoration-foreground/45"
              >
                <HighlightText
                  text={primaryName}
                  query={searchQuery}
                  pinyinInitials={font.pinyinInitials}
                />
              </span>
            )}
            {isMultiFamily && (
              <span className="shrink-0 rounded bg-muted/55 px-1.5 py-0.5 font-mono text-[11px] text-muted-foreground/80 tabular-nums">
                {t("family.countBadge", { count: familyVariants!.length })}
              </span>
            )}
            {!miniMode && (
              <>
                {hasVariableInGroup && (
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      if (!font.isVariable && variableVariantInGroup && onSelectVariant) {
                        onSelectVariant(variableVariantInGroup);
                        setVfExpanded(true);
                      } else {
                        setVfExpanded((v) => !v);
                      }
                    }}
                    title={
                      !font.isVariable && variableVariantInGroup
                        ? t("family.vfSwitchTooltip")
                        : t("family.vfToggleTooltip")
                    }
                    className={cn(
                      "inline-flex shrink-0 items-center gap-0.5 rounded px-1.5 py-0.5 font-mono text-[11px] font-medium transition-colors",
                      showInlineVfControls
                        ? "bg-primary/20 text-primary ring-1 ring-inset ring-primary/30"
                        : "bg-primary/12 text-primary/85 hover:bg-primary/20 hover:text-primary"
                    )}
                  >
                    <SlidersHorizontal className="h-2.5 w-2.5" />
                    <span>VF</span>
                  </button>
                )}
                {!showInlineVariants && (
                  <span className="shrink-0 text-[12px] text-muted-foreground/75">
                    {font.subfamily || weightLabel(font.weightClass)}
                  </span>
                )}
                {!isGrid && font.sourceType !== "system" && !isCloudLibraryFont && (
                  <span className="hidden md:inline shrink-0 text-[11.5px] text-muted-foreground/55">
                    · {sourceBadge}
                  </span>
                )}
              </>
            )}
            {secondaryName && nameDisplayMode === "display" && !miniMode && !isGrid && (
              <span
                title={secondaryName}
                className="hidden lg:inline min-w-0 max-w-[30%] truncate text-[12px] text-muted-foreground/65"
              >
                <HighlightText
                  text={secondaryName}
                  query={searchQuery}
                  pinyinInitials={font.pinyinInitials}
                />
              </span>
            )}
          </div>

          <div className="flex items-center gap-1.5 shrink-0">
            {applyStage && (
              <span
                className={cn(
                  "inline-flex h-5 shrink-0 items-center gap-1 rounded-md px-1.5 text-[11px] font-medium leading-none",
                  applyStage === "done"
                    ? "bg-emerald-500/12 text-emerald-600 dark:text-emerald-400"
                    : "bg-primary/12 text-primary"
                )}
              >
                {applyStage === "done" ? (
                  <Check className="h-2.5 w-2.5 shrink-0" />
                ) : (
                  <Loader2 className="h-2.5 w-2.5 shrink-0 animate-spin" />
                )}
                <span>
                  {applyStage === "downloading"
                    ? t("apply.cardDownloading")
                    : applyStage === "activating"
                      ? t("apply.cardActivating")
                      : applyStage === "applying"
                        ? t("apply.cardApplying")
                        : t("apply.cardApplied")}
                </span>
              </span>
            )}
            {!miniMode && cloudUnloaded && (
              <span className="inline-flex h-5 items-center gap-1 rounded-md bg-muted/70 px-1.5 text-[11px] leading-none text-muted-foreground">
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
            {sysOsBadge && (
              <span
                title={sysOsBadge.title}
                className={cn(
                  "inline-flex h-5 shrink-0 items-center rounded-md px-1.5 font-mono text-[10.5px] leading-none",
                  sysOsBadge.cls
                )}
              >
                {sysOsBadge.label}
              </span>
            )}
            <span
              title={[
                t(licenseHintKey(font.licenseTier)),
                font.licenseNote ? t("licenseHint.note", { note: font.licenseNote }) : "",
              ]
                .filter(Boolean)
                .join("\n")}
              className={cn(
                "inline-flex h-5 shrink-0 items-center rounded-md px-1.5 text-[11px] leading-none",
                licenseBadge.cls
              )}
            >
              {licenseBadge.label}
            </span>
            <span className="mx-0.5 h-3.5 w-px shrink-0 bg-border/60" />
            <FontActivationSwitch font={font} onToggle={onToggleActivate} />
          </div>
        </div>

        {/* Live Specimen Preview */}
        <div
          ref={specimenRef}
          title={
            cloudUnloaded
              ? faceState.status === "loading"
                ? t("card.cloudLoading")
                : t("card.cloudUnloaded")
              : undefined
          }
          className={cn(
            "overflow-hidden text-clip whitespace-nowrap leading-snug select-text transition-colors duration-200",
            // In a stretched (paged) card, auto margins centre the specimen in the spare height.
            fill ? "my-auto" : "mt-1.5",
            magnifierMode && "cursor-zoom-in",
            previewUnloaded ? "text-muted-foreground/45" : "text-foreground/95",
            miniMode
              ? "py-0.5 pr-14"
              : showInlineVariants || showInlineVfControls
                ? "py-1 pr-2"
                : "py-1 pr-16"
          )}
          style={{
            fontFamily: faceState.cssFamily,
            fontSize: `${effectiveSize}px`,
            fontStyle: font.isItalic ? "italic" : "normal",
            fontVariationSettings: variationCss,
          }}
        >
          {displaySpecimen}
        </div>

        {/* Inline Variable Font Axis Sliders */}
        {showInlineVfControls && (
          <div
            className={cn(
              "mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1.5 border-t border-border/35 pt-1.5",
              clickToApply ? "pr-20" : "pr-24"
            )}
            onClick={(e) => e.stopPropagation()}
            onMouseDown={(e) => e.stopPropagation()}
          >
            {cardAxes.slice(0, 4).map((ax) => {
              const val = axisValues[ax.tag] ?? ax.defaultValue;
              const isEn = locale.startsWith("en");
              const human = isEn ? VF_AXIS_LABEL_EN[ax.tag] : VF_AXIS_LABEL_ZH[ax.tag];
              const step = ax.maxValue - ax.minValue > 20 ? 1 : 0.1;
              return (
                <label
                  key={ax.tag}
                  title={`${ax.tag}${human ? ` · ${human}` : ""} (${ax.minValue}..${ax.maxValue})`}
                  className="inline-flex items-center gap-1.5 text-[11px] text-muted-foreground"
                >
                  <span className="shrink-0 font-medium text-foreground/75">
                    {human || ax.tag}
                  </span>
                  <input
                    type="range"
                    min={ax.minValue}
                    max={ax.maxValue}
                    step={step}
                    value={val}
                    onChange={(e) => {
                      const nextVal = Number(e.target.value);
                      setAxisValues((prev) => ({ ...prev, [ax.tag]: nextVal }));
                    }}
                    className="h-1 w-20 sm:w-24 accent-[hsl(var(--primary))] cursor-pointer"
                  />
                  <span className="min-w-[2.1rem] text-right font-mono text-[10.5px] tabular-nums text-muted-foreground/85">
                    {step < 1 ? val.toFixed(1) : Math.round(val)}
                  </span>
                </label>
              );
            })}
            {isAxisModified && (
              <button
                type="button"
                title={t("family.vfReset")}
                onClick={() => {
                  const reset: Record<string, number> = {};
                  for (const ax of cardAxes) reset[ax.tag] = ax.defaultValue;
                  setAxisValues(reset);
                }}
                className="inline-flex h-5 items-center gap-0.5 rounded px-1.5 text-[10.5px] text-primary hover:bg-primary/12 transition-colors"
              >
                <RotateCcw className="h-2.5 w-2.5" />
                <span>{t("filter.reset")}</span>
              </button>
            )}
            {vfLacksCjkForSpecimen && (
              <span
                title={t("family.vfLatinOnlyHint")}
                className="inline-flex items-center gap-1.5 rounded bg-amber-500/12 px-1.5 py-0.5 text-[10.5px] text-amber-800 dark:text-amber-300"
              >
                <span>{t("family.vfLatinOnlyBadge")}</span>
                <span
                  className="text-[12px] text-foreground/90"
                  style={{
                    fontFamily: faceState.cssFamily,
                    fontVariationSettings: variationCss,
                  }}
                >
                  AaBbGg 0123
                </span>
              </span>
            )}
          </div>
        )}

        {/* Sleek Bottom Variant Strip for Multi-Variant Families */}
        {showInlineVariants && (
          <div
            className={cn(
              "no-scrollbar mt-1.5 flex flex-nowrap items-center gap-1 overflow-x-auto border-t border-border/35 pt-1.5",
              clickToApply ? "pr-20" : "pr-24"
            )}
            onClick={(e) => e.stopPropagation()}
            onWheel={(e) => {
              if (Math.abs(e.deltaY) > Math.abs(e.deltaX) && e.currentTarget.scrollWidth > e.currentTarget.clientWidth) {
                e.currentTarget.scrollLeft += e.deltaY;
              }
            }}
          >
            {disambiguatedVariants.map(({ font: v, label }) => {
              const active = v.id === font.id;
              return (
                <button
                  key={v.id}
                  type="button"
                  title={v.fileName ? `${v.displayName} · ${v.fileName}` : v.displayName}
                  onClick={() => onSelectVariant!(v)}
                  className={cn(
                    "h-5 shrink-0 rounded-md px-1.5 text-[11px] leading-none whitespace-nowrap transition-colors",
                    active
                      ? "bg-primary/15 font-medium text-primary ring-1 ring-inset ring-primary/25"
                      : "text-muted-foreground/75 hover:bg-muted/75 hover:text-foreground"
                  )}
                >
                  {label}
                </button>
              );
            })}
            {familyVariants!.length > 7 && onToggleExpand && (
              <button
                type="button"
                onClick={onToggleExpand}
                className="h-5 shrink-0 rounded-md px-1.5 font-mono text-[11px] leading-none text-muted-foreground/75 hover:bg-muted/75 hover:text-foreground transition-colors"
              >
                +{familyVariants!.length - 7}
              </button>
            )}
          </div>
        )}

        {/* Bottom-Right Compact Icon Action Bar with Soft Fade Backdrop */}
        <div
          className={cn(
            "absolute bottom-2 right-2.5 z-10 flex items-center gap-0.5 rounded-lg py-0.5 pl-6 pr-1 transition-colors",
            selected
              ? "group-hover:bg-gradient-to-l group-hover:from-card group-hover:via-card/95 group-hover:to-transparent"
              : "group-hover:bg-gradient-to-l group-hover:from-surface-elevated group-hover:via-surface-elevated/95 group-hover:to-transparent"
          )}
          onClick={(e) => e.stopPropagation()}
        >
          {onWebSearch && (
            <SearchOverviewTriggerButton
              overviewEnabled={Boolean(onHoverSearch)}
              onClick={(e) => onWebSearch(font, e)}
              onMouseEnter={(e) =>
                onHoverSearch?.(font, e.currentTarget.getBoundingClientRect())
              }
              onMouseLeave={() => {
                if (onHoverSearch) cancelSearchOverviewHover();
              }}
              title={t("card.searchTooltip")}
              aria-label={t("card.searchTooltip")}
              iconClassName="h-3.5 w-3.5"
              className="hidden h-6 w-6 items-center justify-center rounded-md text-muted-foreground/70 transition-colors hover:bg-accent/60 hover:text-foreground group-hover:inline-flex"
            />
          )}

          <button
            type="button"
            onClick={() => onToggleFavorite(font)}
            title={
              font.isFavorite
                ? t("card.unfavoriteTooltip")
                : t("card.favoriteTooltip")
            }
            className={cn(
              "h-6 w-6 items-center justify-center rounded-md transition-colors",
              font.isFavorite
                ? "inline-flex text-foreground hover:bg-accent/60"
                : "hidden group-hover:inline-flex text-muted-foreground/70 hover:bg-accent/60 hover:text-foreground"
            )}
          >
            <Star className={cn("h-3.5 w-3.5", font.isFavorite && "fill-current")} />
          </button>

          {!miniMode && onToggleCompare && isCompared && (
            <button
              type="button"
              onClick={() => onToggleCompare(font.id)}
              title={t("menu.removeCompare")}
              className="inline-flex h-6 w-6 items-center justify-center rounded-md text-primary hover:bg-accent/60 transition-colors"
            >
              <Columns2 className="h-3.5 w-3.5" />
            </button>
          )}

          {!miniMode && font.filePath.startsWith("cloud://") && (
            <button
              type="button"
              onClick={() => onSyncSingleFont(font)}
              title={
                isPublicDownloadBlocked(font)
                  ? t("ref.getElsewhereTooltip")
                  : t("card.cloudDownloadTooltip")
              }
              className="hidden group-hover:inline-flex h-6 w-6 items-center justify-center rounded-md text-muted-foreground/70 hover:bg-accent/60 hover:text-foreground transition-colors"
            >
              {isPublicDownloadBlocked(font) ? (
                <ExternalLink className="h-3.5 w-3.5" />
              ) : (
                <CloudDownload className="h-3.5 w-3.5" />
              )}
            </button>
          )}

          <button
            type="button"
            onClick={handleCopyName}
            title={t("card.copyNameTooltip")}
            aria-label={t("card.copyNameTooltip")}
            className={cn(
              "h-6 w-6 items-center justify-center rounded-md text-muted-foreground/70 group-hover:text-foreground hover:bg-accent/60 transition-colors",
              copied ? "inline-flex" : "hidden group-hover:inline-flex"
            )}
          >
            {copied ? (
              <Check className="h-3.5 w-3.5 text-foreground" />
            ) : (
              <Copy className="h-3.5 w-3.5" />
            )}
          </button>

          {!clickToApply && (
            <button
              type="button"
              onClick={() => onApplyFont(font)}
              title={
                targetDisplay.isKnown
                  ? t("detail.applyToApp", { app: targetDisplay.label })
                  : t("card.applyTooltip")
              }
              aria-label={
                targetDisplay.isKnown
                  ? t("detail.applyToApp", { app: targetDisplay.label })
                  : t("card.apply")
              }
              className="hidden group-hover:inline-flex h-6 w-6 items-center justify-center rounded-md text-muted-foreground/70 group-hover:text-foreground hover:bg-accent/60 transition-colors"
            >
              {targetDisplay.isKnown ? (
                <TargetAppIcon kind={targetDisplay.kind} className="h-4 w-4" />
              ) : (
                <Send className="h-3.5 w-3.5" />
              )}
            </button>
          )}
        </div>
      </div>
    );
  }
);
FontCard.displayName = "FontCard";

const COMMERCIAL_TIERS = new Set(["open_source", "free_commercial", "purchased", "system"]);
/** Classic test character (永字八法: it contains all eight basic strokes). */
const GLYPH_DEFAULT_CHAR = "永";
/** Tile padding around the glyph plus the name line. */
const GLYPH_TILE_EXTRA = 56;

interface GlyphTileProps {
  font: FontRecord;
  /** The single character under test. */
  char: string;
  glyphSize: number;
  searchQuery?: string;
  apiBaseUrl: string | null;
  selected: boolean;
  familyVariants?: FontRecord[];
  onCardClick: (font: FontRecord, e: React.MouseEvent) => void;
  applyStage?: "downloading" | "activating" | "applying" | "done" | null;
  magnifierMode?: boolean;
  onHover?: (font: FontRecord | null, pointer?: LoupePointer | null) => void;
  onContextMenu?: (font: FontRecord, e: React.MouseEvent) => void;
  nameDisplayMode?: FontNameDisplayMode;
  onNameContextMenu?: (font: FontRecord, e: React.MouseEvent) => void;
  onDragArm?: (font: FontRecord, e: React.MouseEvent, familyVariants?: FontRecord[]) => void;
  onToggleActivate: (font: FontRecord) => void;
  onWebSearch?: (font: FontRecord, e: React.MouseEvent) => void;
  onHoverSearch?: (font: FontRecord, rect: DOMRect) => void;
}

/** Single-character view: one large glyph in a square tile, the font name underneath. */
const GlyphTile: React.FC<GlyphTileProps> = React.memo(
  ({
    font,
    char,
    glyphSize,
    searchQuery,
    apiBaseUrl,
    selected,
    familyVariants,
    onCardClick,
    applyStage,
    magnifierMode,
    onHover,
    onContextMenu,
    nameDisplayMode = "display",
    onNameContextMenu,
    onDragArm,
    onToggleActivate,
    onWebSearch,
    onHoverSearch,
  }) => {
    const { t, locale } = useI18n();
    const glyphRef = useRef<HTMLSpanElement>(null);
    const name = resolveCardFontName(font, nameDisplayMode, locale);
    const mode: FontFaceLoadMode = canUsePreviewSubset(font, char) ? "preview" : "full";
    const dwellMs =
      isCloudFont(font) &&
      font.filePath.startsWith("cloud://") &&
      !font.isInstalled &&
      !font.isActivated
        ? 160
        : 0;
    const [faceEntry, setFaceEntry] = useState<{
      fontId: string;
      mode: FontFaceLoadMode;
      state: FontFaceLoadResult;
    }>(() => ({
      fontId: font.id,
      mode,
      state: getCachedFontFaceState(font, mode),
    }));
    const face =
      faceEntry.fontId === font.id && faceEntry.mode === mode
        ? faceEntry.state
        : getCachedFontFaceState(font, mode);

    useEffect(() => {
      const cached = getCachedFontFaceState(font, mode);
      if (cached.status === "loaded") {
        setFaceEntry({ fontId: font.id, mode, state: cached });
        return;
      }
      setFaceEntry({ fontId: font.id, mode, state: cached });
      let cancelled = false;
      const handle = acquireFontFace(font, apiBaseUrl, { mode, dwellMs });
      handle.promise.then((res) => {
        if (!cancelled) setFaceEntry({ fontId: font.id, mode, state: res });
      });
      return () => {
        cancelled = true;
        handle.cancel();
      };
    }, [font, apiBaseUrl, mode, dwellMs]);

    const previewUnloaded = isPreviewUnloaded(font, face.status);
    const license = resolveLicenseBadge(font.licenseTier, t);
    const sysOsBadge = resolveSystemOsBadge(font, t, locale);
    const variantCount = familyVariants?.length ?? 1;

    const buildPointer = (e: React.MouseEvent): LoupePointer => {
      const el = glyphRef.current;
      const rect = el?.getBoundingClientRect();
      if (!el || !rect || rect.width <= 0 || rect.height <= 0) {
        return { x: e.clientX, y: e.clientY, onText: false };
      }
      const pad = 6;
      const onText =
        e.clientX >= rect.left - pad &&
        e.clientX <= rect.right + pad &&
        e.clientY >= rect.top - pad &&
        e.clientY <= rect.bottom + pad;
      return {
        x: e.clientX,
        y: e.clientY,
        relX: e.clientX - rect.left,
        relY: e.clientY - rect.top,
        specimenWidth: rect.width,
        specimenHeight: rect.height,
        fontSize: glyphSize,
        text: char,
        tightLeading: true,
        onText,
      };
    };

    return (
      <div
        onClick={(e) => onCardClick(font, e)}
        onMouseDown={(e) => {
          if (e.button !== 0 || !onDragArm) return;
          if ((e.target as HTMLElement).closest("button")) return;
          onDragArm(font, e, familyVariants);
        }}
        onMouseEnter={(e) => onHover?.(font, buildPointer(e))}
        onMouseMove={(e) => {
          if (magnifierMode) onHover?.(font, buildPointer(e));
        }}
        onMouseLeave={() => onHover?.(null, null)}
        onContextMenu={(e) => {
          if (onContextMenu) {
            e.preventDefault();
            onContextMenu(font, e);
          }
        }}
        title={[name, font.subfamily].filter(Boolean).join(" · ")}
        className={cn(
          "group relative flex aspect-square cursor-pointer flex-col overflow-hidden rounded-xl transition-all duration-200",
          previewUnloaded
            ? selected
              ? "bg-muted/75 ring-1 ring-muted-foreground/30 grayscale opacity-70 shadow-none"
              : "bg-muted/65 grayscale opacity-60 shadow-none hover:bg-muted/80"
            : selected
              ? "bg-primary/[0.10] ring-1 ring-primary/35 shadow-card-hover"
              : "bg-card shadow-card-rest hover:bg-surface-elevated hover:shadow-card-hover"
        )}
      >
        <div
          className={cn(
            "flex min-h-0 flex-1 select-text items-center justify-center leading-none transition-colors duration-200",
            magnifierMode && "cursor-zoom-in",
            previewUnloaded ? "text-muted-foreground/45" : "text-foreground/95"
          )}
          style={{
            fontFamily: face.cssFamily,
            fontSize: `${glyphSize}px`,
            fontStyle: font.isItalic ? "italic" : "normal",
          }}
        >
          <span ref={glyphRef} className="inline-block leading-none">
            {char}
          </span>
        </div>
        {applyStage ? (
          <span
            className={cn(
              "absolute left-1.5 top-1.5 z-10 inline-flex items-center gap-0.5 rounded px-1 py-0.5 text-[10px] font-medium leading-none",
              applyStage === "done"
                ? "bg-emerald-500/15 text-emerald-600 dark:text-emerald-400"
                : "bg-primary/15 text-primary"
            )}
          >
            {applyStage === "done" ? (
              <Check className="h-2.5 w-2.5 shrink-0" />
            ) : (
              <Loader2 className="h-2.5 w-2.5 shrink-0 animate-spin" />
            )}
            <span>
              {applyStage === "downloading"
                ? t("apply.cardDownloading")
                : applyStage === "activating"
                  ? t("apply.cardActivating")
                  : applyStage === "applying"
                    ? t("apply.cardApplying")
                    : t("apply.cardApplied")}
            </span>
          </span>
        ) : sysOsBadge ? (
          <span
            title={sysOsBadge.title}
            className={cn(
              "absolute left-1.5 top-1.5 z-10 rounded px-1 py-0.5 font-mono text-[9.5px] leading-none",
              sysOsBadge.cls
            )}
          >
            {sysOsBadge.label}
          </span>
        ) : null}
        <div className="absolute right-1.5 top-1.5 z-10 flex items-center gap-1">
          {onWebSearch && (
            <SearchOverviewTriggerButton
              overviewEnabled={Boolean(onHoverSearch)}
              onClick={(e) => {
                e.stopPropagation();
                onWebSearch(font, e);
              }}
              onMouseEnter={(e) =>
                onHoverSearch?.(font, e.currentTarget.getBoundingClientRect())
              }
              onMouseLeave={() => {
                if (onHoverSearch) cancelSearchOverviewHover();
              }}
              title={t("card.searchTooltip")}
              aria-label={t("card.searchTooltip")}
              iconClassName="h-3 w-3"
              className="hidden h-5 w-5 items-center justify-center rounded-md text-muted-foreground/70 transition-colors hover:bg-accent/60 hover:text-foreground group-hover:inline-flex"
            />
          )}
          <FontActivationSwitch font={font} onToggle={onToggleActivate} compact />
        </div>
        <div className="flex items-center gap-1 px-2 pb-1.5 text-[11px] leading-4">
          {COMMERCIAL_TIERS.has(font.licenseTier) && (
            <span
              title={t(licenseHintKey(font.licenseTier))}
              className={cn("h-1.5 w-1.5 shrink-0 rounded-full", license.cls, "bg-current")}
            />
          )}
          {nameDisplayMode === "hidden" ? (
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                onNameContextMenu?.(font, e);
              }}
              onContextMenu={(e) => {
                if (!onNameContextMenu) return;
                e.preventDefault();
                e.stopPropagation();
                onNameContextMenu(font, e);
              }}
              title={t("card.nameHiddenHint")}
              aria-label={t("card.nameHiddenHint")}
              className="inline-flex h-4 w-4 shrink-0 items-center justify-center rounded text-muted-foreground/50 opacity-0 transition-opacity hover:text-foreground group-hover:opacity-100"
            >
              <EyeOff className="h-3 w-3" />
            </button>
          ) : (
            <span
              title={name}
              onContextMenu={(e) => {
                if (!onNameContextMenu) return;
                e.preventDefault();
                e.stopPropagation();
                onNameContextMenu(font, e);
              }}
              className="min-w-0 flex-1 truncate text-foreground/65 transition-colors hover:text-foreground hover:underline underline-offset-[2px] decoration-foreground/45"
            >
              <HighlightText
                text={name}
                query={searchQuery}
                pinyinInitials={font.pinyinInitials}
              />
            </span>
          )}
          {variantCount > 1 && (
            <span className="shrink-0 font-mono text-muted-foreground/70">{variantCount}</span>
          )}
        </div>
      </div>
    );
  }
);
GlyphTile.displayName = "GlyphTile";

export const FontList: React.FC<FontListProps> = ({
  fonts,
  folders,
  viewMode,
  miniMode,
  groupByFamily = false,
  previewText,
  previewSize,
  searchQuery,
  apiBaseUrl,
  selectedFontId,
  selectedFontIds,
  clickToApply,
  applyingState,
  magnifierMode,
  canUploadPrivate = false,
  targetApp,
  targetMode,
  onSelectFont,
  onSelectFonts,
  onAiCheckCopyright,
  onBatchSetLicense,
  onSyncSelectedFonts,
  onOpenDetail,
  onApplyFont,
  onCopyFontName,
  onToggleActivate,
  onToggleFavorite,
  onSyncSingleFont,
  compareIds,
  onToggleCompare,
  familyExpandCmd,
  onHoverFont,
  onContextMenuFont,
  onAddFontsToCollection,
  onCopyFontsToFolder,
  toolbarHidden = false,
  onToolbarHiddenChange,
  onWebSearchFont,
  onHoverSearchFont,
  activeFilterCount = 0,
  onResetFilters,
}) => {
  const { t, locale } = useI18n();
  const [nameDisplayMode, setNameDisplayMode] = useState<FontNameDisplayMode>(loadCardNameMode);
  const [nameMenu, setNameMenu] = useState<{ font: FontRecord; x: number; y: number } | null>(
    null
  );
  const nameMenuRef = useRef<HTMLDivElement>(null);

  const updateNameDisplayMode = useCallback((next: FontNameDisplayMode) => {
    setNameDisplayMode(next);
    try {
      window.localStorage.setItem(CARD_NAME_MODE_KEY, next);
    } catch {
      /* ignore storage errors */
    }
  }, []);

  const handleNameContextMenu = useCallback((font: FontRecord, e: React.MouseEvent) => {
    setNameMenu({ font, x: e.clientX, y: e.clientY });
  }, []);

  useEffect(() => {
    if (!nameMenu) return;
    const onDown = (e: MouseEvent) => {
      if (nameMenuRef.current && !nameMenuRef.current.contains(e.target as Node)) {
        setNameMenu(null);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setNameMenu(null);
    };
    const onScroll = () => setNameMenu(null);
    window.addEventListener("mousedown", onDown);
    window.addEventListener("keydown", onKey);
    window.addEventListener("scroll", onScroll, true);
    return () => {
      window.removeEventListener("mousedown", onDown);
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("scroll", onScroll, true);
    };
  }, [nameMenu]);

  const scrollRef = useRef<HTMLDivElement>(null);
  const pagedScrollRef = useRef<HTMLDivElement>(null);
  const pagedGridRef = useRef<HTMLDivElement>(null);
  const pagedMenuRef = useRef<HTMLDivElement>(null);
  const [pagedMenuOpen, setPagedMenuOpen] = useState(false);
  const [jumpPageInput, setJumpPageInput] = useState("");
  const anchorFontIdRef = useRef<string | null>(selectedFontId);
  const wheelCooldownRef = useRef<number>(0);

  const [expandedFamilies, setExpandedFamilies] = useState<Record<string, boolean>>({});
  const [activeVariantMap, setActiveVariantMap] = useState<Record<string, string>>({});
  const [currentPage, setCurrentPage] = useState(1);
  const [manualPageSize, setManualPageSize] = useState<"auto" | number>("auto");
  const [pagedColsPref, setPagedColsPref] = useState<"auto" | number>(readPagedColsPref);
  const [pagedViewport, setPagedViewport] = useState({ width: 900, height: 560 });

  const isPaged = !miniMode && viewMode === "paged";
  const effectiveGrid = !miniMode && viewMode === "grid";
  const isGlyph = !miniMode && viewMode === "glyph";

  // Single-character view: the first character of the preview text (永 when empty),
  // sized from the preview-size slider; tiles are square and fill the width.
  const glyphChar = useMemo(
    () => Array.from(previewText.trim())[0] || GLYPH_DEFAULT_CHAR,
    [previewText]
  );
  const glyphSize = Math.round(previewSize * 1.75);
  const [listWidth, setListWidth] = useState(900);

  // Hide the toolbar while scrolling down, bring it back on any scroll up or near the
  // top. The ref mirrors the parent's state, which can also reveal it (Ctrl+K).
  const toolbarHiddenRef = useRef(false);
  toolbarHiddenRef.current = toolbarHidden;
  const hasList = fonts.length > 0;
  useEffect(() => {
    const report = (next: boolean) => {
      if (toolbarHiddenRef.current === next) return;
      toolbarHiddenRef.current = next;
      onToolbarHiddenChange?.(next);
    };
    const el = scrollRef.current;
    if (isPaged || miniMode || !hasList || !el) {
      report(false);
      return;
    }
    let anchor = el.scrollTop;
    let settleUntil = 0;
    const onScroll = () => {
      const top = el.scrollTop;
      const now = performance.now();
      if (top < TOOLBAR_SHOW_NEAR_TOP) {
        anchor = top;
        if (toolbarHiddenRef.current) {
          report(false);
          settleUntil = now + TOOLBAR_SETTLE_MS;
        }
        return;
      }
      // While the toolbar animates, the list resizes and the browser may clamp
      // scrollTop (at the bottom); those aren't the user's scrolls.
      if (now < settleUntil) {
        anchor = top;
        return;
      }
      const delta = top - anchor;
      if (Math.abs(delta) < TOOLBAR_DIRECTION_THRESHOLD) return;
      anchor = top;
      // Don't hide the toolbar out from under someone typing in it.
      const focusInToolbar = Boolean(
        (document.activeElement as HTMLElement | null)?.closest?.("[data-app-toolbar]")
      );
      const next = delta > 0 && top > TOOLBAR_HIDE_AFTER && !focusInToolbar;
      if (next !== toolbarHiddenRef.current) {
        report(next);
        settleUntil = now + TOOLBAR_SETTLE_MS;
      }
    };
    el.addEventListener("scroll", onScroll, { passive: true });
    return () => el.removeEventListener("scroll", onScroll);
  }, [isPaged, miniMode, hasList, onToolbarHiddenChange]);
  useEffect(() => () => onToolbarHiddenChange?.(false), [onToolbarHiddenChange]);

  const selectedIdSet = useMemo(() => {
    if (selectedFontIds && selectedFontIds.length > 0) {
      return new Set(selectedFontIds);
    }
    return selectedFontId ? new Set([selectedFontId]) : new Set<string>();
  }, [selectedFontIds, selectedFontId]);

  const multiSelectActive = selectedIdSet.size > 1;
  const multiSelectedFonts = useMemo(
    () => fonts.filter((f) => selectedIdSet.has(f.id)),
    [fonts, selectedIdSet]
  );

  const folderNameMap = useMemo(() => {
    const map = new Map<string, string>();
    for (const f of folders) map.set(f.id, f.name);
    return map;
  }, [folders]);

  const familyGroups = useMemo<FamilyGroup[]>(() => {
    if (!groupByFamily || miniMode) return [];
    const map = new Map<string, FontRecord[]>();
    for (const f of fonts) {
      const k = getFamilyGroupKey(f);
      const arr = map.get(k);
      if (arr) arr.push(f);
      else map.set(k, [f]);
    }
    const out: FamilyGroup[] = [];
    for (const [key, list] of map.entries()) {
      list.sort(
        (a, b) =>
          a.weightClass - b.weightClass ||
          Number(a.isItalic) - Number(b.isItalic) ||
          a.subfamily.localeCompare(b.subfamily)
      );
      out.push({ key, fonts: list });
    }
    return out;
  }, [fonts, groupByFamily, miniMode]);

  const multiVariantGroups = useMemo(
    () => familyGroups.filter((g) => g.fonts.length > 1),
    [familyGroups]
  );

  const displayItems = useMemo<VirtualRowItem[]>(() => {
    if (!groupByFamily || miniMode) {
      return fonts.map((f) => ({ kind: "single", font: f }));
    }
    const flat: VirtualRowItem[] = [];
    for (const group of familyGroups) {
      if (group.fonts.length === 1) {
        flat.push({ kind: "single", font: group.fonts[0] });
      } else {
        flat.push({ kind: "familyHeader", group });
        if (expandedFamilies[group.key]) {
          for (const member of group.fonts) {
            flat.push({ kind: "single", font: member, nested: true });
          }
        }
      }
    }
    return flat;
  }, [fonts, groupByFamily, miniMode, familyGroups, expandedFamilies]);

  const glyphContentWidth = Math.max(0, listWidth - PAGED_PAD_X);
  const glyphCols = Math.max(
    1,
    Math.floor((glyphContentWidth + PAGED_GAP) / (glyphSize + GLYPH_TILE_EXTRA + PAGED_GAP))
  );
  const glyphTileWidth = (glyphContentWidth - (glyphCols - 1) * PAGED_GAP) / glyphCols;

  const rowSize = isGlyph ? glyphCols : effectiveGrid ? 2 : 1;
  const rows = useMemo<VirtualRowItem[][]>(() => {
    if (rowSize === 1) {
      return displayItems.map((item) => [item]);
    }
    const chunked: VirtualRowItem[][] = [];
    for (let i = 0; i < displayItems.length; i += rowSize) {
      chunked.push(displayItems.slice(i, i + rowSize));
    }
    return chunked;
  }, [displayItems, rowSize]);

  const rowHeightEstimate = miniMode ? 80 : Math.max(96, Math.round(previewSize * 1.4) + 64);
  const scrollRowEstimate = isGlyph ? glyphTileWidth + PAGED_GAP : rowHeightEstimate;

  const virtualizer = useVirtualizer({
    count: isPaged ? 0 : rows.length,
    getScrollElement: () => scrollRef.current,
    estimateSize: () => scrollRowEstimate,
    overscan: 6,
  });

  // Glyph tiles are square, so the scroll view's width decides their columns.
  useEffect(() => {
    if (!isGlyph) return;
    const el = scrollRef.current;
    if (!el) return;
    const measure = () => {
      const w = el.offsetWidth || 900;
      setListWidth((prev) => (prev === w ? prev : w));
    };
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [isGlyph, hasList]);
  // Row heights change with the tile width; drop the cached measurements.
  useEffect(() => {
    if (isGlyph) virtualizer.measure();
  }, [isGlyph, glyphCols, glyphTileWidth, virtualizer]);

  useEffect(() => {
    if (!isPaged) return;
    const el = pagedScrollRef.current;
    if (!el) return;
    const measure = () => {
      // offsetWidth, not clientWidth: a transient scrollbar must not change the
      // measured width, or fitting rows could oscillate.
      const width = el.offsetWidth || 900;
      const height = el.clientHeight || 560;
      setPagedViewport((prev) =>
        prev.width === width && prev.height === height ? prev : { width, height }
      );
    };
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [isPaged]);

  const autoPagedCols = Math.min(
    PAGED_MAX_COLS,
    Math.max(
      1,
      Math.floor(
        (pagedViewport.width - PAGED_PAD_X + PAGED_GAP) / (PAGED_AUTO_MIN_COL_WIDTH + PAGED_GAP)
      )
    )
  );
  const pagedCols = pagedColsPref === "auto" ? autoPagedCols : pagedColsPref;
  // Rows that fit: n·card + (n−1)·gap ≤ viewport − vertical padding.
  const autoRowsEstimate = Math.max(
    1,
    Math.floor(
      (pagedViewport.height - PAGED_PAD_Y + PAGED_GAP) / (rowHeightEstimate + PAGED_GAP)
    )
  );
  // Cards can be taller than the estimate (variant pills, large previews, wrapped
  // badges). If the page still overflows, drop a row. The correction holds until the
  // viewport, preview size or list changes, then fitting starts over from the estimate.
  const fitKey = `${pagedViewport.width}x${pagedViewport.height}|${pagedCols}|${rowHeightEstimate}|${displayItems.length}`;
  const [pagedFit, setPagedFit] = useState({ key: "", shrink: 0 });
  const fitShrink = pagedFit.key === fitKey ? pagedFit.shrink : 0;
  const autoRows = Math.max(1, autoRowsEstimate - fitShrink);
  const autoPageSize = pagedCols * autoRows;

  const effectivePageSize = manualPageSize === "auto" ? autoPageSize : manualPageSize;
  const totalPages = Math.max(1, Math.ceil(displayItems.length / effectivePageSize));
  const pagedRows = Math.max(1, Math.ceil(effectivePageSize / pagedCols));
  const pagedSlots = pagedRows * pagedCols;

  const pagedFitRef = useRef({ active: false, key: fitKey, shrink: fitShrink, rows: autoRows });
  pagedFitRef.current = {
    active: isPaged && manualPageSize === "auto",
    key: fitKey,
    shrink: fitShrink,
    rows: autoRows,
  };
  const fitPagedRows = useCallback(() => {
    const s = pagedFitRef.current;
    const el = pagedScrollRef.current;
    if (!s.active || !el || s.rows <= 1) return;
    if (el.scrollHeight > el.clientHeight + 1) {
      setPagedFit({ key: s.key, shrink: s.shrink + 1 });
    }
  }, []);
  // Before paint, so an overflowing layout is never shown.
  useLayoutEffect(fitPagedRows, [fitPagedRows, fitKey, fitShrink, currentPage, isPaged, manualPageSize]);
  // Cards can also grow after paint (web fonts loading, a family expanding).
  useEffect(() => {
    if (!isPaged || typeof ResizeObserver === "undefined") return;
    const grid = pagedGridRef.current;
    if (!grid) return;
    const ro = new ResizeObserver(() => fitPagedRows());
    ro.observe(grid);
    return () => ro.disconnect();
  }, [isPaged, fitPagedRows]);

  useEffect(() => {
    setCurrentPage(1);
  }, [fonts]);

  useEffect(() => {
    setCurrentPage((p) => Math.min(Math.max(1, p), totalPages));
  }, [totalPages]);

  // Non-passive mouse-wheel page flip handler in Paged Mode
  useEffect(() => {
    if (!isPaged) return;
    const el = pagedScrollRef.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      if (totalPages <= 1 || Math.abs(e.deltaY) < 12) return;
      const canScroll = el.scrollHeight > el.clientHeight + 4;
      if (canScroll) {
        const atTop = el.scrollTop <= 2;
        const atBottom = el.scrollTop + el.clientHeight >= el.scrollHeight - 2;
        if ((e.deltaY > 0 && !atBottom) || (e.deltaY < 0 && !atTop)) {
          return;
        }
      }
      e.preventDefault();
      const now = performance.now();
      if (now - wheelCooldownRef.current < 160) return;
      wheelCooldownRef.current = now;
      setCurrentPage((p) =>
        e.deltaY > 0 ? Math.min(totalPages, p + 1) : Math.max(1, p - 1)
      );
      el.scrollTop = 0;
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  }, [isPaged, totalPages]);

  // Keyboard PageUp / PageDown support in Paged Mode
  useEffect(() => {
    if (!isPaged || totalPages <= 1) return;
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === "INPUT" ||
          target.tagName === "TEXTAREA" ||
          target.tagName === "SELECT" ||
          target.isContentEditable)
      ) {
        return;
      }
      if (e.key === "PageDown") {
        e.preventDefault();
        setCurrentPage((p) => Math.min(totalPages, p + 1));
        if (pagedScrollRef.current) pagedScrollRef.current.scrollTop = 0;
      } else if (e.key === "PageUp") {
        e.preventDefault();
        setCurrentPage((p) => Math.max(1, p - 1));
        if (pagedScrollRef.current) pagedScrollRef.current.scrollTop = 0;
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [isPaged, totalPages]);

  useEffect(() => {
    if (!pagedMenuOpen) return;
    const onDown = (e: MouseEvent) => {
      if (pagedMenuRef.current && !pagedMenuRef.current.contains(e.target as Node)) {
        setPagedMenuOpen(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setPagedMenuOpen(false);
    };
    window.addEventListener("mousedown", onDown);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("mousedown", onDown);
      window.removeEventListener("keydown", onKey);
    };
  }, [pagedMenuOpen]);

  useEffect(() => {
    if (!isPaged) setPagedMenuOpen(false);
  }, [isPaged]);

  const pickGroupActiveFont = (group: FamilyGroup): FontRecord => {
    const pickedId = activeVariantMap[group.key];
    if (pickedId) {
      const hit = group.fonts.find((v) => v.id === pickedId);
      if (hit) return hit;
    }
    if (selectedFontId) {
      const selHit = group.fonts.find((v) => v.id === selectedFontId);
      if (selHit) return selHit;
    }
    return (
      group.fonts.find((v) => v.weightClass === 400 && !v.isItalic) || group.fonts[0]
    );
  };

  const orderedVisibleIds = useMemo(
    () =>
      displayItems.map((it) =>
        it.kind === "familyHeader" ? pickGroupActiveFont(it.group).id : it.font.id
      ),
    [displayItems, activeVariantMap, selectedFontId]
  );

  useEffect(() => {
    if (!selectedFontId) return;
    if (isPaged) {
      const idx = displayItems.findIndex((it) =>
        it.kind === "single"
          ? it.font.id === selectedFontId
          : it.group.fonts.some((v) => v.id === selectedFontId)
      );
      if (idx >= 0) {
        const targetPage = Math.floor(idx / effectivePageSize) + 1;
        setCurrentPage(Math.min(Math.max(1, targetPage), totalPages));
      }
      return;
    }
    if (rows.length === 0) return;
    const rowIdx = rows.findIndex((row) =>
      row.some((it) =>
        it.kind === "single"
          ? it.font.id === selectedFontId
          : it.group.fonts.some((v) => v.id === selectedFontId)
      )
    );
    if (rowIdx >= 0) {
      virtualizer.scrollToIndex(rowIdx, { align: "auto" });
    }
  }, [selectedFontId, isPaged, effectivePageSize, totalPages, displayItems, rows, virtualizer]);

  const toggleFontSelection = (font: FontRecord, useRange: boolean) => {
    if (useRange && anchorFontIdRef.current) {
      const a = orderedVisibleIds.indexOf(anchorFontIdRef.current);
      const b = orderedVisibleIds.indexOf(font.id);
      if (a >= 0 && b >= 0) {
        const start = Math.min(a, b);
        const end = Math.max(a, b);
        const rangeIds = orderedVisibleIds.slice(start, end + 1);
        onSelectFonts?.(rangeIds, font.id);
        onSelectFont(font);
        return;
      }
    }
    const next = new Set(selectedIdSet);
    if (next.has(font.id)) {
      next.delete(font.id);
    } else {
      next.add(font.id);
    }
    anchorFontIdRef.current = font.id;
    const nextArr = Array.from(next);
    const nextPrimary = next.has(font.id)
      ? font.id
      : nextArr[nextArr.length - 1] ?? null;
    onSelectFonts?.(nextArr, nextPrimary);
    if (nextPrimary === font.id) {
      onSelectFont(font);
    }
  };

  const handleCardClick = (font: FontRecord, e: React.MouseEvent) => {
    if (e.ctrlKey || e.metaKey) {
      toggleFontSelection(font, false);
      return;
    }
    if (e.shiftKey) {
      toggleFontSelection(font, true);
      return;
    }
    anchorFontIdRef.current = font.id;
    onSelectFonts?.([font.id], font.id);
    onSelectFont(font);
    if (clickToApply) {
      onApplyFont(font);
    }
  };

  /**
   * Dragging a card carries the whole multi-selection when the card is part of it,
   * otherwise the whole family (family card) or just that font.
   */
  const canDragFont = Boolean(onAddFontsToCollection || onCopyFontsToFolder);

  const handleDragArm = (
    font: FontRecord,
    e: React.MouseEvent,
    familyVariants?: FontRecord[]
  ) => {
    if (!canDragFont) return;
    armFontDrag(
      e,
      () => {
        const own = familyVariants && familyVariants.length > 1 ? familyVariants : [font];
        if (multiSelectActive && own.some((f) => selectedIdSet.has(f.id))) {
          return {
            fonts: multiSelectedFonts,
            label: t("drag.fontCount", { count: multiSelectedFonts.length }),
          };
        }
        if (own.length > 1) {
          const family = locale.startsWith("en")
            ? font.familyEn || font.familyZh || font.displayName
            : font.familyZh || font.familyEn || font.displayName;
          return {
            fonts: own,
            label: t("drag.familyCount", { name: family, count: own.length }),
          };
        }
        return { fonts: own, label: font.displayName };
      },
      (target, dropped) => {
        if (target.kind === "collection") {
          onAddFontsToCollection?.(target.collectionId, dropped);
        } else {
          onCopyFontsToFolder?.(
            target.folderId,
            target.targetDir,
            target.folderName,
            dropped
          );
        }
      }
    );
  };

  useEffect(() => {
    if (!familyExpandCmd) return;
    if (!familyExpandCmd.expand) {
      setExpandedFamilies({});
      return;
    }
    const next: Record<string, boolean> = {};
    for (const g of multiVariantGroups) {
      next[g.key] = true;
    }
    setExpandedFamilies(next);
  }, [familyExpandCmd?.seq]);

  const pagedItems = useMemo(() => {
    if (!isPaged) return [];
    const start = (currentPage - 1) * effectivePageSize;
    return displayItems.slice(start, start + effectivePageSize);
  }, [isPaged, displayItems, currentPage, effectivePageSize]);

  const pageNumbers = useMemo(() => {
    if (totalPages <= 7) {
      return Array.from({ length: totalPages }, (_, i) => i + 1);
    }
    const set = new Set<number>([1, totalPages, currentPage]);
    if (currentPage > 1) set.add(currentPage - 1);
    if (currentPage < totalPages) set.add(currentPage + 1);
    const sorted = Array.from(set).sort((a, b) => a - b);
    const tokens: Array<number | "..."> = [];
    for (let i = 0; i < sorted.length; i += 1) {
      if (i > 0 && sorted[i] - sorted[i - 1] > 1) {
        tokens.push("...");
      }
      tokens.push(sorted[i]);
    }
    return tokens;
  }, [currentPage, totalPages]);

  if (fonts.length === 0) {
    return (
      <div className="flex h-full flex-col items-center justify-center px-6 text-center text-muted-foreground">
        <div className="text-sm font-medium text-foreground/85">
          {t("list.emptyTitle")}
        </div>
        <p className="mt-1.5 max-w-sm text-xs leading-relaxed text-muted-foreground">
          {t("list.emptyDesc")}
        </p>
        {activeFilterCount > 0 && onResetFilters && (
          <button
            type="button"
            onClick={onResetFilters}
            className="mt-3.5 inline-flex h-8 items-center gap-1.5 rounded-lg bg-primary/15 px-3 text-xs font-medium text-primary ring-1 ring-primary/25 transition-colors hover:bg-primary/22"
          >
            <RotateCcw className="h-3.5 w-3.5" />
            <span>{t("list.emptyResetFilters", { count: activeFilterCount })}</span>
          </button>
        )}
      </div>
    );
  }

  const renderGlyphItem = (item: VirtualRowItem) => {
    const isFamily = item.kind === "familyHeader";
    const font = isFamily ? pickGroupActiveFont(item.group) : item.font;
    const selected = isFamily
      ? multiSelectActive
        ? item.group.fonts.some((v) => selectedIdSet.has(v.id))
        : item.group.fonts.some((v) => v.id === selectedFontId)
      : selectedIdSet.has(font.id);
    return (
      <GlyphTile
        key={isFamily ? `fam-${item.group.key}` : font.id}
        font={font}
        char={glyphChar}
        glyphSize={glyphSize}
        searchQuery={searchQuery}
        apiBaseUrl={apiBaseUrl}
        selected={selected}
        familyVariants={isFamily ? item.group.fonts : undefined}
        onCardClick={handleCardClick}
        applyStage={applyingState?.fontId === font.id ? applyingState.stage : null}
        magnifierMode={magnifierMode}
        onHover={onHoverFont}
        onContextMenu={onContextMenuFont}
        nameDisplayMode={nameDisplayMode}
        onNameContextMenu={handleNameContextMenu}
        onDragArm={canDragFont ? handleDragArm : undefined}
        onToggleActivate={onToggleActivate}
        onWebSearch={onWebSearchFont}
        onHoverSearch={onHoverSearchFont}
      />
    );
  };

  const renderRowItem = (item: VirtualRowItem) => {
    if (item.kind === "familyHeader") {
      const group = item.group;
      const font = pickGroupActiveFont(group);
      const isExpanded = Boolean(expandedFamilies[group.key]);
      const isSelected = multiSelectActive
        ? group.fonts.some((v) => selectedIdSet.has(v.id))
        : group.fonts.some((v) => v.id === selectedFontId);
      return (
        <FontCard
          key={`fam-${group.key}`}
          font={font}
          folderName={font.folderId ? folderNameMap.get(font.folderId) : undefined}
          miniMode={miniMode}
          isGrid={effectiveGrid || (isPaged && pagedCols >= 2)}
          fill={isPaged}
          previewText={previewText}
          previewSize={previewSize}
          searchQuery={searchQuery}
          apiBaseUrl={apiBaseUrl}
          selected={isSelected}
          applyStage={applyingState?.fontId === font.id ? applyingState.stage : null}
          magnifierMode={magnifierMode}
          canUploadPrivate={canUploadPrivate}
          familyVariants={group.fonts}
          expanded={isExpanded}
          onToggleExpand={() =>
            setExpandedFamilies((prev) => ({
              ...prev,
              [group.key]: !prev[group.key],
            }))
          }
          onSelectVariant={(variant) => {
            setActiveVariantMap((prev) => ({
              ...prev,
              [group.key]: variant.id,
            }));
            anchorFontIdRef.current = variant.id;
            onSelectFonts?.([variant.id], variant.id);
            onSelectFont(variant);
          }}
          onCardClick={handleCardClick}
          onOpenDetail={onOpenDetail}
          onApplyFont={onApplyFont}
          targetApp={targetApp}
          targetMode={targetMode}
          clickToApply={clickToApply}
          onCopyFontName={onCopyFontName}
          onToggleActivate={onToggleActivate}
          onToggleFavorite={onToggleFavorite}
          onSyncSingleFont={onSyncSingleFont}
          isCompared={compareIds?.includes(font.id)}
          onToggleCompare={onToggleCompare}
          onHover={onHoverFont}
          onContextMenu={onContextMenuFont}
          nameDisplayMode={nameDisplayMode}
          onNameContextMenu={handleNameContextMenu}
          onDragArm={canDragFont ? handleDragArm : undefined}
          onWebSearch={onWebSearchFont}
          onHoverSearch={onHoverSearchFont}
        />
      );
    }

    const font = item.font;
    return (
      <FontCard
        key={font.id}
        font={font}
        folderName={font.folderId ? folderNameMap.get(font.folderId) : undefined}
        miniMode={miniMode}
        isGrid={effectiveGrid || (isPaged && pagedCols >= 2)}
        fill={isPaged}
        previewText={previewText}
        previewSize={previewSize}
        searchQuery={searchQuery}
        apiBaseUrl={apiBaseUrl}
        selected={selectedIdSet.has(font.id)}
        applyStage={applyingState?.fontId === font.id ? applyingState.stage : null}
        magnifierMode={magnifierMode}
        canUploadPrivate={canUploadPrivate}
        nested={item.nested}
        onCardClick={handleCardClick}
        onOpenDetail={onOpenDetail}
        onApplyFont={onApplyFont}
        targetApp={targetApp}
        targetMode={targetMode}
        clickToApply={clickToApply}
        onCopyFontName={onCopyFontName}
        onToggleActivate={onToggleActivate}
        onToggleFavorite={onToggleFavorite}
        onSyncSingleFont={onSyncSingleFont}
        isCompared={compareIds?.includes(font.id)}
        onToggleCompare={onToggleCompare}
        onHover={onHoverFont}
        onContextMenu={onContextMenuFont}
        nameDisplayMode={nameDisplayMode}
        onNameContextMenu={handleNameContextMenu}
        onDragArm={canDragFont ? handleDragArm : undefined}
        onWebSearch={onWebSearchFont}
        onHoverSearch={onHoverSearchFont}
      />
    );
  };

  return (
    <div className="flex h-full flex-col overflow-hidden">
      {multiSelectActive && !miniMode && (
        <div className="mx-4 mb-2 flex shrink-0 items-center justify-between rounded-xl bg-primary/15 px-3.5 py-1.5 text-[12px] select-none">
          <div className="flex items-center gap-2 font-medium text-foreground">
            <span>{t("multi.selectedCount", { count: multiSelectedFonts.length })}</span>
          </div>
          <div className="flex items-center gap-1.5">
            {canUploadPrivate &&
              onSyncSelectedFonts &&
              multiSelectedFonts.some(
                (f) => f.sourceType !== "public" && !f.filePath.startsWith("cloud://")
              ) && (
                <button
                  type="button"
                  onClick={() => onSyncSelectedFonts(multiSelectedFonts)}
                  className="inline-flex items-center gap-1 rounded-lg bg-card px-2.5 py-1 text-[12px] font-medium text-foreground shadow-card-rest hover:bg-surface-elevated transition-colors"
                >
                  <CloudUpload className="h-3 w-3 text-primary" />
                  <span>{t("multi.syncR2Batch")}</span>
                </button>
              )}
            {onBatchSetLicense && (
              <select
                value=""
                onChange={(e) => {
                  const val = e.target.value;
                  if (!val) return;
                  onBatchSetLicense(
                    multiSelectedFonts,
                    val as import("../types").LicenseTier | "reset_auto"
                  );
                }}
                className="h-7 rounded-lg border border-border bg-card px-2 text-[12px] text-foreground focus:border-primary focus:outline-none"
              >
                <option value="">{t("multi.batchLicense")}...</option>
                <option value="open_source">{t("license.openSource")}</option>
                <option value="free_commercial">{t("license.freeCommercial")}</option>
                <option value="purchased">{t("license.purchased")}</option>
                <option value="system">{t("license.system")}</option>
                <option value="commercial_check">{t("license.check")}</option>
                <option value="restricted">{t("license.restricted")}</option>
                <option value="reset_auto">{t("license.resetAuto")}</option>
              </select>
            )}
            {onAiCheckCopyright && (
              <button
                type="button"
                onClick={() => onAiCheckCopyright(multiSelectedFonts)}
                className="inline-flex items-center gap-1 rounded-lg bg-primary px-2.5 py-1 text-[12px] font-medium text-primary-foreground hover:brightness-110 transition-all"
              >
                <Sparkles className="h-3 w-3" />
                <span>{t("multi.aiBatchCheck")}</span>
              </button>
            )}
            <button
              type="button"
              onClick={() =>
                onSelectFonts?.(
                  selectedFontId ? [selectedFontId] : [],
                  selectedFontId
                )
              }
              className="rounded-lg bg-background/60 px-2.5 py-1 text-[12px] text-muted-foreground hover:bg-card hover:text-foreground transition-colors"
            >
              {t("multi.clearSelection")}
            </button>
          </div>
        </div>
      )}

      {isPaged ? (
        <>
          <div ref={pagedScrollRef} className="flex-1 overflow-y-auto px-4 py-2.5">
            {/* A fixed number of equal rows fills the viewport, so every page (the last,
                shorter one included) has the same card height. */}
            <div
              ref={pagedGridRef}
              className="grid min-h-full gap-2.5"
              style={{
                gridTemplateColumns: `repeat(${pagedCols}, minmax(0, 1fr))`,
                gridTemplateRows: `repeat(${pagedRows}, 1fr)`,
              }}
            >
              {pagedItems.map((item) => renderRowItem(item))}
              {Array.from({ length: Math.max(0, pagedSlots - pagedItems.length) }, (_, i) => (
                <div key={`pad-${i}`} aria-hidden style={{ minHeight: rowHeightEstimate }} />
              ))}
            </div>
          </div>

          <div className="grid h-9 shrink-0 grid-cols-[1fr_auto_1fr] items-center gap-2 bg-background px-4 text-[12px] text-muted-foreground select-none">
            {/* Left: concise page / total count */}
            <div
              className="min-w-0 justify-self-start truncate font-mono text-[11.5px] tabular-nums text-muted-foreground/85"
              title={t("paged.wheelHint")}
            >
              <span>
                {currentPage} / {totalPages}
              </span>
              <span className="hidden md:inline text-muted-foreground/60">
                {" · "}
                {t("paged.totalShort", { total: displayItems.length })}
              </span>
            </div>

            {/* Center: lightweight single-row page controls */}
            <div className="flex items-center justify-self-center gap-0.5">
              <button
                type="button"
                disabled={currentPage <= 1}
                onClick={() => {
                  setCurrentPage((p) => Math.max(1, p - 1));
                  if (pagedScrollRef.current) pagedScrollRef.current.scrollTop = 0;
                }}
                className="inline-flex h-6 w-6 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-accent/70 hover:text-foreground disabled:opacity-30 disabled:hover:bg-transparent"
              >
                <ChevronLeft className="h-3.5 w-3.5" />
              </button>

              {pageNumbers.map((tok, idx) =>
                tok === "..." ? (
                  <span
                    key={`dots-${idx}`}
                    className="px-1 text-[11.5px] text-muted-foreground/55"
                  >
                    …
                  </span>
                ) : (
                  <button
                    key={tok}
                    type="button"
                    onClick={() => {
                      setCurrentPage(tok);
                      if (pagedScrollRef.current) pagedScrollRef.current.scrollTop = 0;
                    }}
                    className={cn(
                      "h-6 min-w-[24px] rounded-md px-1.5 font-mono text-[11.5px] tabular-nums transition-colors",
                      tok === currentPage
                        ? "bg-primary/15 text-primary font-medium"
                        : "text-muted-foreground hover:bg-accent/70 hover:text-foreground"
                    )}
                  >
                    {tok}
                  </button>
                )
              )}

              <button
                type="button"
                disabled={currentPage >= totalPages}
                onClick={() => {
                  setCurrentPage((p) => Math.min(totalPages, p + 1));
                  if (pagedScrollRef.current) pagedScrollRef.current.scrollTop = 0;
                }}
                className="inline-flex h-6 w-6 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-accent/70 hover:text-foreground disabled:opacity-30 disabled:hover:bg-transparent"
              >
                <ChevronRight className="h-3.5 w-3.5" />
              </button>
            </div>

            {/* Right: compact popover menu trigger for columns / per-page / jump */}
            <div ref={pagedMenuRef} className="relative justify-self-end">
              {(() => {
                const hasCustomLayout =
                  pagedColsPref !== "auto" || manualPageSize !== "auto";
                return (
                  <button
                    type="button"
                    onClick={() => setPagedMenuOpen((v) => !v)}
                    title={t("paged.layoutMenuTooltip")}
                    aria-expanded={pagedMenuOpen}
                    className={cn(
                      "relative inline-flex h-6 items-center gap-1 rounded-md px-2 text-[11.5px] transition-colors",
                      pagedMenuOpen || hasCustomLayout
                        ? "bg-primary/12 text-primary"
                        : "text-muted-foreground hover:bg-accent/70 hover:text-foreground"
                    )}
                  >
                    <SlidersHorizontal className="h-3.5 w-3.5" />
                    <span className="hidden sm:inline">{t("paged.layoutMenu")}</span>
                    {hasCustomLayout && (
                      <span className="h-1.5 w-1.5 rounded-full bg-primary" />
                    )}
                  </button>
                );
              })()}

              {pagedMenuOpen && (
                <div className="absolute bottom-[calc(100%+6px)] right-0 z-50 w-60 rounded-xl border border-border bg-popover/95 p-3 text-[12px] text-popover-foreground shadow-popover-soft backdrop-blur-md space-y-3 animate-fade-in">
                  {/* Columns per row */}
                  <div className="space-y-1.5">
                    <div className="flex items-center justify-between text-[11.5px]">
                      <span className="font-medium text-foreground/90">
                        {t("paged.columns")}
                      </span>
                      <span className="font-mono text-[11px] text-muted-foreground">
                        {pagedColsPref === "auto"
                          ? t("paged.colsAuto", { count: autoPagedCols })
                          : t("paged.colsN", { count: pagedColsPref })}
                      </span>
                    </div>
                    <div className="grid grid-cols-5 gap-1">
                      {(["auto", 1, 2, 3, 4] as const).map((opt) => {
                        const active = pagedColsPref === opt;
                        return (
                          <button
                            key={String(opt)}
                            type="button"
                            onClick={() => {
                              setPagedColsPref(opt);
                              try {
                                if (opt === "auto") window.localStorage.removeItem(PAGED_COLS_KEY);
                                else window.localStorage.setItem(PAGED_COLS_KEY, String(opt));
                              } catch {
                                /* preference just won't persist */
                              }
                              setCurrentPage(1);
                            }}
                            className={cn(
                              "h-6 rounded-md text-[11.5px] tabular-nums transition-colors",
                              active
                                ? "bg-primary/15 font-medium text-primary"
                                : "bg-muted/60 text-muted-foreground hover:bg-accent hover:text-foreground"
                            )}
                          >
                            {opt === "auto" ? t("paged.autoShort") : opt}
                          </button>
                        );
                      })}
                    </div>
                  </div>

                  {/* Items per page */}
                  <div className="space-y-1.5">
                    <div className="flex items-center justify-between text-[11.5px]">
                      <span className="font-medium text-foreground/90">
                        {t("paged.perPage")}
                      </span>
                      <span className="font-mono text-[11px] text-muted-foreground">
                        {manualPageSize === "auto"
                          ? t("paged.auto", { count: autoPageSize })
                          : manualPageSize}
                      </span>
                    </div>
                    <div className="grid grid-cols-5 gap-1">
                      {(["auto", 6, 10, 16, 24] as const).map((opt) => {
                        const active = manualPageSize === opt;
                        return (
                          <button
                            key={String(opt)}
                            type="button"
                            onClick={() => {
                              setManualPageSize(opt);
                              setCurrentPage(1);
                            }}
                            className={cn(
                              "h-6 rounded-md text-[11.5px] tabular-nums transition-colors",
                              active
                                ? "bg-primary/15 font-medium text-primary"
                                : "bg-muted/60 text-muted-foreground hover:bg-accent hover:text-foreground"
                            )}
                          >
                            {opt === "auto" ? t("paged.autoShort") : opt}
                          </button>
                        );
                      })}
                    </div>
                  </div>

                  {/* Quick page jump */}
                  {totalPages > 1 && (
                    <form
                      onSubmit={(e) => {
                        e.preventDefault();
                        const n = parseInt(jumpPageInput.trim(), 10);
                        if (!Number.isFinite(n)) return;
                        const clamped = Math.min(totalPages, Math.max(1, n));
                        setCurrentPage(clamped);
                        if (pagedScrollRef.current) pagedScrollRef.current.scrollTop = 0;
                        setJumpPageInput("");
                        setPagedMenuOpen(false);
                      }}
                      className="flex items-center justify-between gap-2 pt-0.5"
                    >
                      <span className="shrink-0 text-[11.5px] font-medium text-foreground/90">
                        {t("paged.jumpTo")}
                      </span>
                      <div className="flex items-center gap-1">
                        <input
                          type="number"
                          min={1}
                          max={totalPages}
                          value={jumpPageInput}
                          onChange={(e) => setJumpPageInput(e.target.value)}
                          onKeyDown={(e) => e.stopPropagation()}
                          placeholder={`1-${totalPages}`}
                          className="h-6 w-20 rounded-md border border-border bg-background px-2 font-mono text-[11.5px] tabular-nums text-foreground focus:border-primary focus:outline-none"
                        />
                        <button
                          type="submit"
                          disabled={!jumpPageInput.trim()}
                          className="h-6 rounded-md bg-primary/15 px-2 text-[11.5px] font-medium text-primary transition-colors hover:bg-primary/25 disabled:opacity-35"
                        >
                          {t("paged.jumpGo")}
                        </button>
                      </div>
                    </form>
                  )}

                  {/* Shortcut hint tucked cleanly inside the menu */}
                  <div className="border-t border-border/70 pt-2 text-[11px] text-muted-foreground/75">
                    {t("paged.wheelHint")}
                  </div>
                </div>
              )}
            </div>
          </div>
        </>
      ) : (
        <div ref={scrollRef} className="flex-1 overflow-y-auto px-4 py-2.5">
          <div
            style={{
              height: `${virtualizer.getTotalSize()}px`,
              width: "100%",
              position: "relative",
            }}
          >
            {virtualizer.getVirtualItems().map((virtualRow) => {
              const rowItems = rows[virtualRow.index] || [];
              return (
                <div
                  key={virtualRow.key}
                  data-index={virtualRow.index}
                  ref={virtualizer.measureElement}
                  style={{
                    position: "absolute",
                    top: 0,
                    left: 0,
                    width: "100%",
                    transform: `translateY(${virtualRow.start}px)`,
                  }}
                  className="pb-2.5"
                >
                  <div
                    className="grid gap-2.5"
                    style={{ gridTemplateColumns: `repeat(${rowSize}, minmax(0, 1fr))` }}
                  >
                    {rowItems.map((item) =>
                      isGlyph ? renderGlyphItem(item) : renderRowItem(item)
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {nameMenu && (
        <div
          ref={nameMenuRef}
          style={{
            left: Math.min(nameMenu.x, Math.max(8, window.innerWidth - 260)),
            top: Math.min(nameMenu.y, Math.max(8, window.innerHeight - 280)),
          }}
          className="popover-enter fixed z-[80] w-max min-w-[180px] max-w-[256px] rounded-lg border border-border/70 bg-popover/95 p-1 shadow-popover-soft backdrop-blur-md select-none"
        >
          <div className="px-2 py-1 text-[10.5px] font-medium text-muted-foreground/80">
            {t("card.nameMenuTitle")}
          </div>
          {(
            [
              {
                mode: "display" as const,
                label: t("card.nameModeDisplay"),
                preview: resolveCardFontName(nameMenu.font, "display", locale),
              },
              {
                mode: "family_zh" as const,
                label: t("card.nameModeFamilyZh"),
                preview: nameMenu.font.familyZh?.trim() || "",
              },
              {
                mode: "family_en" as const,
                label: t("card.nameModeFamilyEn"),
                preview: nameMenu.font.familyEn?.trim() || "",
              },
              {
                mode: "postscript" as const,
                label: t("card.nameModePostscript"),
                preview: nameMenu.font.postscriptName?.trim() || "",
              },
              {
                mode: "full_name" as const,
                label: t("card.nameModeFullName"),
                preview: nameMenu.font.fullName?.trim() || "",
              },
              {
                mode: "file_name" as const,
                label: t("card.nameModeFileName"),
                preview: nameMenu.font.fileName?.trim() || "",
              },
            ] as const
          ).map((item) => {
            const active = nameDisplayMode === item.mode;
            return (
              <button
                key={item.mode}
                type="button"
                title={item.preview || item.label}
                onClick={() => {
                  updateNameDisplayMode(item.mode);
                  setNameMenu(null);
                }}
                className={cn(
                  "flex w-full items-center justify-between gap-2.5 rounded-md px-2 py-1 text-left text-[11.5px] whitespace-nowrap transition-colors",
                  active
                    ? "bg-accent text-foreground font-medium"
                    : "text-popover-foreground hover:bg-accent/60"
                )}
              >
                <span className="shrink-0">{item.label}</span>
                <span className="flex min-w-0 items-center gap-1">
                  {item.preview && (
                    <span className="max-w-[116px] truncate font-mono text-[10.5px] text-muted-foreground/80">
                      {item.preview}
                    </span>
                  )}
                  {active && <Check className="h-3 w-3 shrink-0 text-foreground/80" />}
                </span>
              </button>
            );
          })}
          <div className="my-0.5 h-px bg-border/70" />
          <button
            type="button"
            onClick={() => {
              updateNameDisplayMode("hidden");
              setNameMenu(null);
            }}
            className={cn(
              "flex w-full items-center justify-between gap-2 rounded-md px-2 py-1 text-left text-[11.5px] whitespace-nowrap transition-colors",
              nameDisplayMode === "hidden"
                ? "bg-accent text-foreground font-medium"
                : "text-popover-foreground hover:bg-accent/60"
            )}
          >
            <span className="inline-flex items-center gap-1.5">
              <EyeOff className="h-3 w-3 text-muted-foreground" />
              <span>{t("card.nameModeHidden")}</span>
            </span>
            {nameDisplayMode === "hidden" && (
              <Check className="h-3 w-3 shrink-0 text-foreground/80" />
            )}
          </button>
          {nameDisplayMode !== "hidden" && (
            <>
              <div className="my-0.5 h-px bg-border/70" />
              <button
                type="button"
                onClick={() => {
                  const curText = resolveCardFontName(nameMenu.font, nameDisplayMode, locale);
                  if (curText) {
                    if (onCopyFontName) {
                      onCopyFontName(nameMenu.font, curText);
                    } else {
                      void navigator.clipboard?.writeText(curText);
                    }
                  }
                  setNameMenu(null);
                }}
                className="flex w-full items-center gap-1.5 rounded-md px-2 py-1 text-left text-[11.5px] text-popover-foreground whitespace-nowrap transition-colors hover:bg-accent/60"
              >
                <Copy className="h-3 w-3 text-muted-foreground" />
                <span>{t("card.nameCopyCurrent")}</span>
              </button>
            </>
          )}
        </div>
      )}
    </div>
  );
};
