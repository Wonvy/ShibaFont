import React, { useEffect, useMemo, useRef, useState } from "react";
import { useVirtualizer } from "@tanstack/react-virtual";
import {
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronsDownUp,
  ChevronsUpDown,
  Cloud,
  CloudDownload,
  CloudUpload,
  Columns2,
  Copy,
  Info,
  Power,
  Send,
  Sparkles,
  Star,
} from "lucide-react";
import type { FontRecord, FontViewMode, WatchedFolder } from "../types";
import { ensureFontFaceLoaded, getCachedCssFamily } from "../lib/fontLoader";
import type { LoupePointer } from "./FontLoupeOverlay";
import { useI18n } from "../lib/i18n";
import { cn } from "../lib/utils";

interface FontListProps {
  fonts: FontRecord[];
  folders: WatchedFolder[];
  viewMode: FontViewMode;
  miniMode: boolean;
  groupByFamily?: boolean;
  previewText: string;
  previewSize: number;
  apiBaseUrl: string | null;
  selectedFontId: string | null;
  selectedFontIds?: string[];
  clickToApply: boolean;
  magnifierMode?: boolean;
  canUploadPrivate?: boolean;
  onSelectFont: (font: FontRecord) => void;
  onSelectFonts?: (ids: string[], primaryId: string | null) => void;
  onAiCheckCopyright?: (fonts: FontRecord[]) => void;
  onSyncSelectedFonts?: (fonts: FontRecord[]) => void;
  onOpenDetail: (font: FontRecord) => void;
  onApplyFont: (font: FontRecord) => void;
  onCopyFontName?: (font: FontRecord, name: string) => void;
  onToggleActivate: (font: FontRecord) => void;
  onToggleFavorite: (font: FontRecord) => void;
  onSyncSingleFont: (font: FontRecord) => void;
  compareIds?: string[];
  onToggleCompare?: (fontId: string) => void;
  onHoverFont?: (font: FontRecord | null, pointer?: LoupePointer | null) => void;
  onContextMenuFont?: (font: FontRecord, e: React.MouseEvent) => void;
}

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

interface FontCardProps {
  font: FontRecord;
  folderName?: string;
  miniMode: boolean;
  isGrid?: boolean;
  previewText: string;
  previewSize: number;
  apiBaseUrl: string | null;
  selected: boolean;
  multiSelectActive?: boolean;
  magnifierMode?: boolean;
  canUploadPrivate?: boolean;
  familyVariants?: FontRecord[];
  expanded?: boolean;
  nested?: boolean;
  onToggleExpand?: () => void;
  onSelectVariant?: (variant: FontRecord) => void;
  onCardClick: (font: FontRecord, e: React.MouseEvent) => void;
  onToggleMultiSelect?: (font: FontRecord, e: React.MouseEvent) => void;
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
}

const FontCard: React.FC<FontCardProps> = React.memo(
  ({
    font,
    folderName,
    miniMode,
    isGrid = false,
    previewText,
    previewSize,
    apiBaseUrl,
    selected,
    multiSelectActive = false,
    magnifierMode,
    canUploadPrivate = false,
    familyVariants,
    expanded,
    nested,
    onToggleExpand,
    onSelectVariant,
    onCardClick,
    onToggleMultiSelect,
    onOpenDetail,
    onApplyFont,
    onCopyFontName,
    onToggleActivate,
    onToggleFavorite,
    onSyncSingleFont,
    isCompared = false,
    onToggleCompare,
    onHover,
    onContextMenu,
  }) => {
    const { t, locale } = useI18n();
    const [cssFamily, setCssFamily] = useState<string>(() => getCachedCssFamily(font));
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
      let cancelled = false;
      ensureFontFaceLoaded(font, apiBaseUrl).then((fam) => {
        if (!cancelled) setCssFamily(fam);
      });
      return () => {
        cancelled = true;
      };
    }, [font, apiBaseUrl]);

    const sourceBadge =
      font.sourceType === "system"
        ? t("card.sourceSystem")
        : font.sourceType === "cloud"
          ? t("card.sourceCloud")
          : font.sourceType === "public"
            ? t("card.sourcePublic")
            : folderName || t("card.sourceFolder");

    const primaryName =
      locale.startsWith("en") ? font.familyEn || font.displayName : font.displayName;
    const secondaryName =
      locale.startsWith("en")
        ? font.familyZh && font.familyZh !== font.familyEn
          ? font.familyZh
          : ""
        : font.familyZh && font.familyEn && font.familyZh !== font.familyEn
          ? font.familyEn
          : "";

    const displaySpecimen = previewText.trim() || primaryName;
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
      const specRect = specimenRef.current?.getBoundingClientRect();
      if (!specRect) {
        return { x: e.clientX, y: e.clientY };
      }
      return {
        x: e.clientX,
        y: e.clientY,
        relX: e.clientX - specRect.left,
        relY: e.clientY - specRect.top,
        specimenWidth: specRect.width,
        specimenHeight: specRect.height,
      };
    };

    const isMultiFamily = Boolean(familyVariants && familyVariants.length > 1);
    const hasVariableInGroup =
      font.isVariable || Boolean(familyVariants?.some((v) => v.isVariable));

    return (
      <div
        onClick={(e) => onCardClick(font, e)}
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
          "group relative flex flex-col justify-between rounded-lg border bg-card transition-all",
          magnifierMode ? "cursor-zoom-in" : "cursor-pointer",
          miniMode ? "px-2.5 py-2" : "px-3.5 py-3",
          nested && "ml-3 border-l-2 border-l-primary/35",
          selected
            ? "border-primary/60 ring-1 ring-primary/35 shadow-card-hover"
            : "border-border shadow-card-rest hover:border-foreground/20 hover:bg-surface-elevated hover:shadow-card-hover"
        )}
      >
        {/* Top Metadata Row */}
        <div className="flex items-center justify-between gap-2 min-w-0">
          <div className="flex items-center gap-1.5 min-w-0 flex-1 overflow-hidden">
            {onToggleMultiSelect && !miniMode && (
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  onToggleMultiSelect(font, e);
                }}
                title={t("multi.toggleSelect")}
                className={cn(
                  "inline-flex h-4 w-4 shrink-0 items-center justify-center rounded border transition-all",
                  selected && multiSelectActive
                    ? "border-primary bg-primary text-primary-foreground opacity-100"
                    : multiSelectActive
                      ? "border-border bg-background text-transparent opacity-100 hover:border-primary/60"
                      : "border-border bg-background text-transparent opacity-0 group-hover:opacity-100 hover:border-primary/60"
                )}
              >
                <Check className="h-2.5 w-2.5" />
              </button>
            )}
            {isMultiFamily && onToggleExpand && (
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  onToggleExpand();
                }}
                title={expanded ? t("family.collapse") : t("family.expand")}
                className="inline-flex h-5 w-5 shrink-0 items-center justify-center rounded border border-border/80 bg-surface text-muted-foreground hover:border-primary/40 hover:text-foreground transition-colors"
              >
                {expanded ? (
                  <ChevronDown className="h-3 w-3" />
                ) : (
                  <ChevronRight className="h-3 w-3" />
                )}
              </button>
            )}

            <span
              title={primaryName}
              className="min-w-0 truncate text-[12.5px] font-medium text-foreground"
            >
              {primaryName}
            </span>
            {isMultiFamily && (
              <span className="shrink-0 rounded border border-border bg-surface px-1.5 py-px font-mono text-[10px] text-muted-foreground">
                {t("family.countBadge", { count: familyVariants!.length })}
              </span>
            )}
            {secondaryName && !miniMode && !isGrid && (
              <span
                title={secondaryName}
                className="hidden lg:inline min-w-0 max-w-[35%] truncate text-[11px] text-muted-foreground"
              >
                {secondaryName}
              </span>
            )}
          </div>

          {!miniMode && (
            <div className="flex items-center gap-1 shrink-0">
              {hasVariableInGroup && (
                <span
                  title={t("family.variableTooltip")}
                  className="rounded border border-border/70 bg-surface/70 px-1.5 py-px font-mono text-[10px] text-muted-foreground"
                >
                  VF
                </span>
              )}
              {!isGrid && font.licenseTier === "open_source" && (
                <span className="rounded border border-emerald-500/30 bg-emerald-500/10 px-1.5 py-px text-[10px] text-emerald-500">
                  {t("license.openSource")}
                </span>
              )}
              {!isGrid && font.licenseTier === "free_commercial" && (
                <span className="rounded border border-emerald-500/30 bg-emerald-500/10 px-1.5 py-px text-[10px] text-emerald-500">
                  {t("license.freeCommercial")}
                </span>
              )}
              {!isGrid && font.licenseTier === "purchased" && (
                <span className="rounded border border-sky-500/35 bg-sky-500/10 px-1.5 py-px text-[10px] text-sky-500">
                  {t("license.purchased")}
                </span>
              )}
              {!isGrid && font.licenseTier === "restricted" && (
                <span className="rounded border border-rose-500/35 bg-rose-500/10 px-1.5 py-px text-[10px] text-rose-500">
                  {t("license.restricted")}
                </span>
              )}
              <span className="rounded border border-border/70 bg-surface/70 px-1.5 py-px text-[10px] text-muted-foreground">
                {font.subfamily || weightLabel(font.weightClass)}
              </span>
              <span className="rounded border border-border/70 bg-surface/70 px-1.5 py-px text-[10px] uppercase text-muted-foreground">
                {font.fileExt}
              </span>
              {!isGrid && font.sourceType !== "system" && (
                <span className="px-1 text-[10px] text-muted-foreground/75">
                  {sourceBadge}
                </span>
              )}
            </div>
          )}
        </div>

        {/* Inline Variant Switcher Pills for Multi-Variant Families */}
        {isMultiFamily && !miniMode && onSelectVariant && (
          <div
            className="mt-1.5 flex flex-wrap items-center gap-1"
            onClick={(e) => e.stopPropagation()}
          >
            {familyVariants!.slice(0, 7).map((v) => {
              const active = v.id === font.id;
              return (
                <button
                  key={v.id}
                  type="button"
                  onClick={() => onSelectVariant(v)}
                  className={cn(
                    "rounded border px-1.5 py-px text-[10px] transition-colors",
                    active
                      ? "border-foreground/25 bg-accent text-foreground font-medium"
                      : "border-border/70 bg-background/70 text-muted-foreground hover:text-foreground"
                  )}
                >
                  {v.subfamily || weightLabel(v.weightClass)}
                </button>
              );
            })}
            {familyVariants!.length > 7 && onToggleExpand && (
              <button
                type="button"
                onClick={onToggleExpand}
                className="rounded border border-border/70 bg-background/70 px-1.5 py-px text-[10px] text-muted-foreground hover:bg-accent hover:text-foreground"
              >
                +{familyVariants!.length - 7}
              </button>
            )}
          </div>
        )}

        {/* Live Specimen Preview */}
        <div
          ref={specimenRef}
          className={cn(
            "mt-1.5 overflow-hidden text-ellipsis whitespace-nowrap leading-snug text-foreground/95 select-text",
            miniMode ? "py-0.5 pr-14" : "py-1 pr-16"
          )}
          style={{
            fontFamily: cssFamily,
            fontSize: `${effectiveSize}px`,
            fontStyle: font.isItalic ? "italic" : "normal",
          }}
        >
          {displaySpecimen}
        </div>

        {/* Bottom-Right Compact Icon Action Bar */}
        <div
          className="absolute bottom-2 right-2.5 z-10 flex items-center gap-0.5 rounded-md border border-transparent px-0.5 py-0.5 transition-colors group-hover:border-border/70 group-hover:bg-card/95 group-hover:backdrop-blur-sm group-hover:shadow-sm"
          onClick={(e) => e.stopPropagation()}
        >
          {!font.isInstalled && (
            <button
              type="button"
              onClick={() => onToggleActivate(font)}
              title={
                font.isActivated
                  ? t("card.deactivateTooltip")
                  : t("card.activateTooltip")
              }
              className={cn(
                "h-6 w-6 items-center justify-center rounded transition-colors",
                font.isActivated
                  ? "inline-flex text-foreground hover:bg-accent"
                  : "hidden group-hover:inline-flex text-muted-foreground/70 hover:bg-accent hover:text-foreground"
              )}
            >
              {font.isActivated ? (
                <CheckCircle2 className="h-3.5 w-3.5" />
              ) : (
                <Power className="h-3.5 w-3.5" />
              )}
            </button>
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
              "h-6 w-6 items-center justify-center rounded transition-colors",
              font.isFavorite
                ? "inline-flex text-foreground hover:bg-accent"
                : "hidden group-hover:inline-flex text-muted-foreground/70 hover:bg-accent hover:text-foreground"
            )}
          >
            <Star className={cn("h-3.5 w-3.5", font.isFavorite && "fill-current")} />
          </button>

          {!miniMode && onToggleCompare && (
            <button
              type="button"
              onClick={() => onToggleCompare(font.id)}
              title={isCompared ? t("menu.removeCompare") : t("menu.addCompare")}
              className={cn(
                "h-6 w-6 items-center justify-center rounded transition-colors",
                isCompared
                  ? "inline-flex bg-accent text-foreground"
                  : "hidden group-hover:inline-flex text-muted-foreground/70 hover:bg-accent hover:text-foreground"
              )}
            >
              <Columns2 className="h-3.5 w-3.5" />
            </button>
          )}

          {!miniMode && (
            <>
              {(font.filePath.startsWith("cloud://") ||
                (font.sourceType !== "public" &&
                  (canUploadPrivate || font.cloudSynced))) && (
                <button
                  type="button"
                  onClick={() => onSyncSingleFont(font)}
                  title={
                    font.filePath.startsWith("cloud://")
                      ? t("card.cloudDownloadTooltip")
                      : font.cloudSynced
                        ? t("card.cloudSyncedTooltip")
                        : t("card.cloudUploadTooltip")
                  }
                  className={cn(
                    "h-6 w-6 items-center justify-center rounded transition-colors",
                    font.cloudSynced
                      ? "inline-flex text-foreground/80 hover:bg-accent"
                      : "hidden group-hover:inline-flex text-muted-foreground/70 hover:bg-accent hover:text-foreground"
                  )}
                >
                  {font.filePath.startsWith("cloud://") ? (
                    <CloudDownload className="h-3.5 w-3.5" />
                  ) : font.cloudSynced ? (
                    <Cloud className="h-3.5 w-3.5" />
                  ) : (
                    <CloudUpload className="h-3.5 w-3.5" />
                  )}
                </button>
              )}

              <button
                type="button"
                onClick={() => onOpenDetail(font)}
                title={t("card.detailTooltip")}
                className="hidden group-hover:inline-flex h-6 w-6 items-center justify-center rounded text-muted-foreground/70 hover:bg-accent hover:text-foreground transition-colors"
              >
                <Info className="h-3.5 w-3.5" />
              </button>
            </>
          )}

          <button
            type="button"
            onClick={handleCopyName}
            title={t("card.copyNameTooltip")}
            aria-label={t("card.copyNameTooltip")}
            className="inline-flex h-6 w-6 items-center justify-center rounded text-muted-foreground/75 group-hover:text-foreground hover:bg-accent transition-colors"
          >
            {copied ? (
              <Check className="h-3.5 w-3.5 text-foreground" />
            ) : (
              <Copy className="h-3.5 w-3.5" />
            )}
          </button>

          <button
            type="button"
            onClick={() => onApplyFont(font)}
            title={t("card.applyTooltip")}
            aria-label={t("card.apply")}
            className="inline-flex h-6 w-6 items-center justify-center rounded text-muted-foreground/75 group-hover:text-foreground hover:bg-accent transition-colors"
          >
            <Send className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>
    );
  }
);
FontCard.displayName = "FontCard";

export const FontList: React.FC<FontListProps> = ({
  fonts,
  folders,
  viewMode,
  miniMode,
  groupByFamily = false,
  previewText,
  previewSize,
  apiBaseUrl,
  selectedFontId,
  selectedFontIds,
  clickToApply,
  magnifierMode,
  canUploadPrivate = false,
  onSelectFont,
  onSelectFonts,
  onAiCheckCopyright,
  onSyncSelectedFonts,
  onOpenDetail,
  onApplyFont,
  onCopyFontName,
  onToggleActivate,
  onToggleFavorite,
  onSyncSingleFont,
  compareIds,
  onToggleCompare,
  onHoverFont,
  onContextMenuFont,
}) => {
  const { t } = useI18n();
  const scrollRef = useRef<HTMLDivElement>(null);
  const pagedScrollRef = useRef<HTMLDivElement>(null);
  const anchorFontIdRef = useRef<string | null>(selectedFontId);
  const wheelCooldownRef = useRef<number>(0);

  const [expandedFamilies, setExpandedFamilies] = useState<Record<string, boolean>>({});
  const [activeVariantMap, setActiveVariantMap] = useState<Record<string, string>>({});
  const [currentPage, setCurrentPage] = useState(1);
  const [manualPageSize, setManualPageSize] = useState<"auto" | number>("auto");
  const [pagedViewport, setPagedViewport] = useState({ width: 900, height: 560 });

  const isPaged = !miniMode && viewMode === "paged";
  const effectiveGrid = !miniMode && viewMode === "grid";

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

  const rows = useMemo<VirtualRowItem[][]>(() => {
    if (!effectiveGrid) {
      return displayItems.map((item) => [item]);
    }
    const paired: VirtualRowItem[][] = [];
    for (let i = 0; i < displayItems.length; i += 2) {
      paired.push(displayItems.slice(i, i + 2));
    }
    return paired;
  }, [displayItems, effectiveGrid]);

  const rowHeightEstimate = miniMode ? 80 : Math.max(96, previewSize + 76);

  const virtualizer = useVirtualizer({
    count: isPaged ? 0 : rows.length,
    getScrollElement: () => scrollRef.current,
    estimateSize: () => rowHeightEstimate,
    overscan: 6,
  });

  useEffect(() => {
    if (!isPaged) return;
    const el = pagedScrollRef.current;
    if (!el) return;
    const measure = () => {
      setPagedViewport({
        width: el.clientWidth || 900,
        height: el.clientHeight || 560,
      });
    };
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [isPaged]);

  const pagedCols = pagedViewport.width >= 680 ? 2 : 1;
  const autoPageSize = useMemo(() => {
    const cardH = rowHeightEstimate + 8;
    const autoRows = Math.max(2, Math.floor((pagedViewport.height - 16) / cardH));
    return Math.max(2, pagedCols * autoRows);
  }, [pagedCols, pagedViewport.height, rowHeightEstimate]);

  const effectivePageSize = manualPageSize === "auto" ? autoPageSize : manualPageSize;
  const totalPages = Math.max(1, Math.ceil(displayItems.length / effectivePageSize));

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

  const handleToggleMultiSelect = (font: FontRecord, e: React.MouseEvent) => {
    toggleFontSelection(font, e.shiftKey);
  };

  const toggleAllFamilies = (expand: boolean) => {
    const next: Record<string, boolean> = {};
    if (expand) {
      for (const g of multiVariantGroups) {
        next[g.key] = true;
      }
    }
    setExpandedFamilies(next);
  };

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
      </div>
    );
  }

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
          isGrid={effectiveGrid || (isPaged && pagedCols === 2)}
          previewText={previewText}
          previewSize={previewSize}
          apiBaseUrl={apiBaseUrl}
          selected={isSelected}
          multiSelectActive={multiSelectActive}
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
          onToggleMultiSelect={handleToggleMultiSelect}
          onOpenDetail={onOpenDetail}
          onApplyFont={onApplyFont}
          onCopyFontName={onCopyFontName}
          onToggleActivate={onToggleActivate}
          onToggleFavorite={onToggleFavorite}
          onSyncSingleFont={onSyncSingleFont}
          isCompared={compareIds?.includes(font.id)}
          onToggleCompare={onToggleCompare}
          onHover={onHoverFont}
          onContextMenu={onContextMenuFont}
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
        isGrid={effectiveGrid || (isPaged && pagedCols === 2)}
        previewText={previewText}
        previewSize={previewSize}
        apiBaseUrl={apiBaseUrl}
        selected={selectedIdSet.has(font.id)}
        multiSelectActive={multiSelectActive}
        magnifierMode={magnifierMode}
        canUploadPrivate={canUploadPrivate}
        nested={item.nested}
        onCardClick={handleCardClick}
        onToggleMultiSelect={handleToggleMultiSelect}
        onOpenDetail={onOpenDetail}
        onApplyFont={onApplyFont}
        onCopyFontName={onCopyFontName}
        onToggleActivate={onToggleActivate}
        onToggleFavorite={onToggleFavorite}
        onSyncSingleFont={onSyncSingleFont}
        isCompared={compareIds?.includes(font.id)}
        onToggleCompare={onToggleCompare}
        onHover={onHoverFont}
        onContextMenu={onContextMenuFont}
      />
    );
  };

  return (
    <div className="flex h-full flex-col overflow-hidden">
      {multiSelectActive && !miniMode && (
        <div className="flex shrink-0 items-center justify-between border-b border-primary/25 bg-primary/8 px-3 py-1.5 text-[11.5px] select-none">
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
                  className="inline-flex items-center gap-1 rounded-md border border-border bg-card px-2.5 py-0.5 text-[11px] font-medium text-foreground hover:bg-accent transition-colors"
                >
                  <CloudUpload className="h-3 w-3 text-primary" />
                  <span>{t("multi.syncR2Batch")}</span>
                </button>
              )}
            {onAiCheckCopyright && (
              <button
                type="button"
                onClick={() => onAiCheckCopyright(multiSelectedFonts)}
                className="inline-flex items-center gap-1 rounded-md border border-primary/40 bg-primary/15 px-2.5 py-0.5 text-[11px] font-medium text-primary hover:bg-primary/20 transition-colors"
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
              className="rounded-md border border-border bg-card px-2 py-0.5 text-[11px] text-muted-foreground hover:text-foreground transition-colors"
            >
              {t("multi.clearSelection")}
            </button>
          </div>
        </div>
      )}

      {groupByFamily && !miniMode && multiVariantGroups.length > 0 && (
        <div className="flex shrink-0 items-center justify-between border-b border-border/60 bg-surface/20 px-3 py-1 text-[11px] text-muted-foreground select-none">
          <span>
            {t("family.summaryBar", {
              families: multiVariantGroups.length,
              total: fonts.length,
            })}
          </span>
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => toggleAllFamilies(true)}
              className="inline-flex items-center gap-1 rounded border border-border bg-card px-2 py-0.5 text-[10.5px] text-muted-foreground hover:text-foreground"
            >
              <ChevronsUpDown className="h-3 w-3" />
              <span>{t("family.expandAll")}</span>
            </button>
            <button
              type="button"
              onClick={() => toggleAllFamilies(false)}
              className="inline-flex items-center gap-1 rounded border border-border bg-card px-2 py-0.5 text-[10.5px] text-muted-foreground hover:text-foreground"
            >
              <ChevronsDownUp className="h-3 w-3" />
              <span>{t("family.collapseAll")}</span>
            </button>
          </div>
        </div>
      )}

      {isPaged ? (
        <>
          <div ref={pagedScrollRef} className="flex-1 overflow-y-auto px-3 py-3">
            <div
              className={cn(
                "grid gap-2",
                pagedCols === 2 ? "grid-cols-2" : "grid-cols-1"
              )}
            >
              {pagedItems.map((item) => renderRowItem(item))}
            </div>
          </div>

          <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-t border-border bg-surface/40 px-3 py-1.5 text-[11px] text-muted-foreground select-none">
            <div className="flex items-center gap-2">
              <span className="tabular-nums">
                {t("paged.info", {
                  page: currentPage,
                  totalPages,
                  total: displayItems.length,
                })}
              </span>
              <span className="hidden sm:inline rounded border border-border/70 bg-card/60 px-1.5 py-px text-[10px] text-muted-foreground">
                {t("paged.wheelHint")}
              </span>
            </div>

            <div className="flex items-center gap-1">
              <button
                type="button"
                disabled={currentPage <= 1}
                onClick={() => {
                  setCurrentPage((p) => Math.max(1, p - 1));
                  if (pagedScrollRef.current) pagedScrollRef.current.scrollTop = 0;
                }}
                className="inline-flex h-6 w-6 items-center justify-center rounded border border-border bg-card text-foreground transition-colors hover:bg-accent disabled:opacity-40"
              >
                <ChevronLeft className="h-3.5 w-3.5" />
              </button>

              {pageNumbers.map((tok, idx) =>
                tok === "..." ? (
                  <span key={`dots-${idx}`} className="px-1 text-muted-foreground">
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
                      "h-6 min-w-[24px] rounded border px-1.5 font-mono text-[11px] tabular-nums transition-colors",
                      tok === currentPage
                        ? "border-primary/50 bg-primary/15 text-primary font-medium"
                        : "border-border bg-card text-muted-foreground hover:text-foreground"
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
                className="inline-flex h-6 w-6 items-center justify-center rounded border border-border bg-card text-foreground transition-colors hover:bg-accent disabled:opacity-40"
              >
                <ChevronRight className="h-3.5 w-3.5" />
              </button>
            </div>

            <label className="flex items-center gap-1.5">
              <span>{t("paged.perPage")}</span>
              <select
                value={manualPageSize === "auto" ? "auto" : String(manualPageSize)}
                onChange={(e) => {
                  const v = e.target.value;
                  setManualPageSize(v === "auto" ? "auto" : Number(v));
                  setCurrentPage(1);
                }}
                className="h-6 rounded border border-border bg-card px-1.5 text-[11px] text-foreground focus:border-primary focus:outline-none"
              >
                <option value="auto">{t("paged.auto", { count: autoPageSize })}</option>
                <option value="6">6</option>
                <option value="10">10</option>
                <option value="16">16</option>
                <option value="24">24</option>
              </select>
            </label>
          </div>
        </>
      ) : (
        <div ref={scrollRef} className="flex-1 overflow-y-auto px-3 py-3">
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
                  className="pb-2"
                >
                  <div
                    className={cn(
                      "grid gap-2",
                      effectiveGrid ? "grid-cols-2" : "grid-cols-1"
                    )}
                  >
                    {rowItems.map((item) => renderRowItem(item))}
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
};
