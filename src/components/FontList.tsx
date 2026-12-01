import React, { useEffect, useMemo, useRef, useState } from "react";
import { useVirtualizer } from "@tanstack/react-virtual";
import {
  CheckCircle2,
  Cloud,
  CloudDownload,
  CloudUpload,
  Info,
  Power,
  Send,
  Star,
} from "lucide-react";
import type { FontRecord, WatchedFolder } from "../types";
import { ensureFontFaceLoaded, getCachedCssFamily } from "../lib/fontLoader";
import { useI18n } from "../lib/i18n";
import { cn } from "../lib/utils";

interface FontListProps {
  fonts: FontRecord[];
  folders: WatchedFolder[];
  viewMode: "list" | "grid";
  miniMode: boolean;
  previewText: string;
  previewSize: number;
  apiBaseUrl: string | null;
  selectedFontId: string | null;
  clickToApply: boolean;
  magnifierMode?: boolean;
  onSelectFont: (font: FontRecord) => void;
  onOpenDetail: (font: FontRecord) => void;
  onApplyFont: (font: FontRecord) => void;
  onToggleActivate: (font: FontRecord) => void;
  onToggleFavorite: (font: FontRecord) => void;
  onSyncSingleFont: (font: FontRecord) => void;
  onHoverFont?: (font: FontRecord | null, pointer?: { x: number; y: number } | null) => void;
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

interface FontCardProps {
  font: FontRecord;
  folderName?: string;
  miniMode: boolean;
  previewText: string;
  previewSize: number;
  apiBaseUrl: string | null;
  selected: boolean;
  magnifierMode?: boolean;
  onCardClick: (font: FontRecord) => void;
  onOpenDetail: (font: FontRecord) => void;
  onApplyFont: (font: FontRecord) => void;
  onToggleActivate: (font: FontRecord) => void;
  onToggleFavorite: (font: FontRecord) => void;
  onSyncSingleFont: (font: FontRecord) => void;
  onHover?: (font: FontRecord | null, pointer?: { x: number; y: number } | null) => void;
  onContextMenu?: (font: FontRecord, e: React.MouseEvent) => void;
}

const FontCard: React.FC<FontCardProps> = React.memo(
  ({
    font,
    folderName,
    miniMode,
    previewText,
    previewSize,
    apiBaseUrl,
    selected,
    magnifierMode,
    onCardClick,
    onOpenDetail,
    onApplyFont,
    onToggleActivate,
    onToggleFavorite,
    onSyncSingleFont,
    onHover,
    onContextMenu,
  }) => {
    const { t, locale } = useI18n();
    const [cssFamily, setCssFamily] = useState<string>(() => getCachedCssFamily(font));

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

    return (
      <div
        onClick={() => onCardClick(font)}
        onMouseEnter={(e) => onHover?.(font, { x: e.clientX, y: e.clientY })}
        onMouseMove={(e) => {
          if (magnifierMode) onHover?.(font, { x: e.clientX, y: e.clientY });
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
          selected
            ? "border-primary/60 ring-1 ring-primary/35 shadow-card-hover"
            : "border-border shadow-card-rest hover:border-foreground/20 hover:bg-surface-elevated hover:shadow-card-hover"
        )}
      >
        {/* Top Metadata Row */}
        <div className="flex items-center justify-between gap-2 min-w-0">
          <div className="flex items-center gap-1.5 min-w-0">
            <span
              className={cn(
                "h-1.5 w-1.5 shrink-0 rounded-full",
                font.isActivated
                  ? "bg-emerald-500"
                  : font.sourceType === "cloud"
                    ? "bg-sky-500"
                    : "bg-zinc-500/50"
              )}
              title={font.isActivated ? t("card.activated") : t("card.inactive")}
            />
            <span className="truncate text-[12.5px] font-medium text-foreground">
              {primaryName}
            </span>
            {secondaryName && !miniMode && (
              <span className="hidden sm:inline truncate text-[11px] text-muted-foreground">
                {secondaryName}
              </span>
            )}
          </div>

          <div className="flex items-center gap-1 shrink-0">
            {!miniMode && (
              <>
                <span className="rounded border border-border/80 bg-surface px-1.5 py-px text-[10px] font-medium text-muted-foreground">
                  {weightLabel(font.weightClass)}
                </span>
                <span className="rounded border border-border/80 bg-surface px-1.5 py-px text-[10px] uppercase text-muted-foreground">
                  {font.fileExt}
                </span>
                <span className="rounded bg-muted px-1.5 py-px text-[10px] text-muted-foreground">
                  {sourceBadge}
                </span>
              </>
            )}

            {/* Quick Hover Actions */}
            <div
              className="flex items-center gap-0.5 ml-1"
              onClick={(e) => e.stopPropagation()}
            >
              <button
                type="button"
                onClick={() => onApplyFont(font)}
                title={t("card.applyTooltip")}
                className="inline-flex h-6 items-center gap-1 rounded px-1.5 text-[11px] font-medium text-primary hover:bg-primary/15 transition-colors"
              >
                <Send className="h-3 w-3" />
                {!miniMode && <span className="hidden md:inline">{t("card.apply")}</span>}
              </button>

              {!font.isInstalled && font.sourceType !== "cloud" && (
                <button
                  type="button"
                  onClick={() => onToggleActivate(font)}
                  title={
                    font.isActivated
                      ? t("card.deactivateTooltip")
                      : t("card.activateTooltip")
                  }
                  className={cn(
                    "inline-flex h-6 w-6 items-center justify-center rounded transition-colors",
                    font.isActivated
                      ? "text-emerald-500 hover:bg-emerald-500/15"
                      : "text-muted-foreground hover:bg-accent hover:text-foreground"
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
                  "inline-flex h-6 w-6 items-center justify-center rounded transition-colors",
                  font.isFavorite
                    ? "text-amber-500 hover:bg-amber-500/15"
                    : "text-muted-foreground/70 opacity-60 group-hover:opacity-100 hover:bg-accent hover:text-foreground"
                )}
              >
                <Star className={cn("h-3.5 w-3.5", font.isFavorite && "fill-current")} />
              </button>

              {!miniMode && (
                <>
                  <button
                    type="button"
                    onClick={() => onSyncSingleFont(font)}
                    title={
                      font.sourceType === "cloud"
                        ? t("card.cloudDownloadTooltip")
                        : font.cloudSynced
                          ? t("card.cloudSyncedTooltip")
                          : t("card.cloudUploadTooltip")
                    }
                    className={cn(
                      "inline-flex h-6 w-6 items-center justify-center rounded transition-colors",
                      font.cloudSynced
                        ? "text-sky-500 hover:bg-sky-500/15"
                        : "text-muted-foreground/70 opacity-0 group-hover:opacity-100 hover:bg-accent hover:text-foreground"
                    )}
                  >
                    {font.sourceType === "cloud" ? (
                      <CloudDownload className="h-3.5 w-3.5" />
                    ) : font.cloudSynced ? (
                      <Cloud className="h-3.5 w-3.5" />
                    ) : (
                      <CloudUpload className="h-3.5 w-3.5" />
                    )}
                  </button>

                  <button
                    type="button"
                    onClick={() => onOpenDetail(font)}
                    title={t("card.detailTooltip")}
                    className="inline-flex h-6 w-6 items-center justify-center rounded text-muted-foreground/70 opacity-0 group-hover:opacity-100 hover:bg-accent hover:text-foreground transition-colors"
                  >
                    <Info className="h-3.5 w-3.5" />
                  </button>
                </>
              )}
            </div>
          </div>
        </div>

        {/* Live Specimen Preview */}
        <div
          className={cn(
            "mt-1.5 overflow-hidden text-ellipsis whitespace-nowrap leading-snug text-foreground/95 select-text",
            miniMode ? "py-0.5" : "py-1"
          )}
          style={{
            fontFamily: cssFamily,
            fontSize: `${effectiveSize}px`,
            fontStyle: font.isItalic ? "italic" : "normal",
          }}
        >
          {displaySpecimen}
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
  previewText,
  previewSize,
  apiBaseUrl,
  selectedFontId,
  clickToApply,
  magnifierMode,
  onSelectFont,
  onOpenDetail,
  onApplyFont,
  onToggleActivate,
  onToggleFavorite,
  onSyncSingleFont,
  onHoverFont,
  onContextMenuFont,
}) => {
  const { t } = useI18n();
  const scrollRef = useRef<HTMLDivElement>(null);

  const folderNameMap = useMemo(() => {
    const map = new Map<string, string>();
    for (const f of folders) map.set(f.id, f.name);
    return map;
  }, [folders]);

  const effectiveGrid = !miniMode && viewMode === "grid";
  const rows = useMemo(() => {
    if (!effectiveGrid) {
      return fonts.map((f) => [f]);
    }
    const paired: FontRecord[][] = [];
    for (let i = 0; i < fonts.length; i += 2) {
      paired.push(fonts.slice(i, i + 2));
    }
    return paired;
  }, [fonts, effectiveGrid]);

  const rowHeightEstimate = miniMode ? 80 : Math.max(96, previewSize + 64);

  const virtualizer = useVirtualizer({
    count: rows.length,
    getScrollElement: () => scrollRef.current,
    estimateSize: () => rowHeightEstimate,
    overscan: 6,
  });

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

  return (
    <div ref={scrollRef} className="h-full overflow-y-auto px-3 py-3">
      <div
        style={{
          height: `${virtualizer.getTotalSize()}px`,
          width: "100%",
          position: "relative",
        }}
      >
        {virtualizer.getVirtualItems().map((virtualRow) => {
          const items = rows[virtualRow.index] || [];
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
                {items.map((font) => (
                  <FontCard
                    key={font.id}
                    font={font}
                    folderName={font.folderId ? folderNameMap.get(font.folderId) : undefined}
                    miniMode={miniMode}
                    previewText={previewText}
                    previewSize={previewSize}
                    apiBaseUrl={apiBaseUrl}
                    selected={selectedFontId === font.id}
                    magnifierMode={magnifierMode}
                    onCardClick={(f) => {
                      onSelectFont(f);
                      if (clickToApply) {
                        onApplyFont(f);
                      }
                    }}
                    onOpenDetail={onOpenDetail}
                    onApplyFont={onApplyFont}
                    onToggleActivate={onToggleActivate}
                    onToggleFavorite={onToggleFavorite}
                    onSyncSingleFont={onSyncSingleFont}
                    onHover={onHoverFont}
                    onContextMenu={onContextMenuFont}
                  />
                ))}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
};
