import React, { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
  BookOpen,
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Columns2,
  Grid3x3,
  Layers,
  LayoutGrid,
  List,
  ScanSearch,
  Search,
  SlidersHorizontal,
  Sparkles,
  X,
  ZoomIn,
} from "lucide-react";
import type { FontViewMode } from "../types";
import { useI18n } from "../lib/i18n";
import { cn } from "../lib/utils";
export {
  DIRECT_BRIDGE_APPS,
  TARGET_APP_LABELS,
  TargetAppIcon,
  inferAppKindFromFileName,
  resolveTargetAppDisplay,
} from "./TargetAppControl";

interface FontToolbarProps {
  searchQuery: string;
  onSearchChange: (q: string) => void;
  searchInputRef: React.RefObject<HTMLInputElement>;
  previewText: string;
  onPreviewTextChange: (t: string) => void;
  previewSize: number;
  onPreviewSizeChange: (s: number) => void;
  viewMode: FontViewMode;
  onViewModeChange: (m: FontViewMode) => void;
  magnifierMode: boolean;
  onToggleMagnifier: () => void;
  rightPanelOpen: boolean;
  onToggleRightPanel: () => void;
  groupByFamily: boolean;
  onToggleGroupByFamily: () => void;
  compareCount: number;
  onOpenCompare: () => void;
  onExpandAllFamilies?: () => void;
  onCollapseAllFamilies?: () => void;
  onOpenImageMatch?: () => void;
  filterBar?: React.ReactNode;
  filterMenuOpen?: boolean;
  miniMode: boolean;
  /** Scroll view scrolling down: hide the whole toolbar (scrolling up shows it). */
  scrollHidden?: boolean;
}

export const FontToolbar: React.FC<FontToolbarProps> = ({
  searchQuery,
  onSearchChange,
  searchInputRef,
  previewText,
  onPreviewTextChange,
  previewSize,
  onPreviewSizeChange,
  viewMode,
  onViewModeChange,
  magnifierMode,
  onToggleMagnifier,
  rightPanelOpen,
  onToggleRightPanel,
  groupByFamily,
  onToggleGroupByFamily,
  compareCount,
  onOpenCompare,
  onExpandAllFamilies,
  onCollapseAllFamilies,
  onOpenImageMatch,
  filterBar,
  filterMenuOpen = false,
  miniMode,
  scrollHidden = false,
}) => {
  const { t } = useI18n();
  const [presetMenuOpen, setPresetMenuOpen] = useState(false);
  const [optionsMenuOpen, setOptionsMenuOpen] = useState(false);
  const [sizeDragging, setSizeDragging] = useState(false);
  // Never hide Row 1 while its own menus are open; Row 2 (filterBar) stays pinned outside
  // the collapsing wrapper so hovering filter dropdowns never shifts Row 1 height.
  const hidden = scrollHidden && !presetMenuOpen && !optionsMenuOpen;
  const presetMenuRef = useRef<HTMLDivElement>(null);
  const optionsMenuRef = useRef<HTMLDivElement>(null);
  const optionsBtnRef = useRef<HTMLButtonElement>(null);
  const viewSwitchRef = useRef<HTMLDivElement>(null);
  const lastViewWheelAtRef = useRef(0);
  const lastSizeWheelAtRef = useRef(0);
  const sizeBadgeTimerRef = useRef<number | null>(null);
  const [wheelSizeBadge, setWheelSizeBadge] = useState<{ left: number; top: number } | null>(null);

  useEffect(() => {
    const el = optionsBtnRef.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      if (e.deltaY === 0) return;
      e.preventDefault();
      e.stopPropagation();
      const now = Date.now();
      if (now - lastSizeWheelAtRef.current < 35) return;
      lastSizeWheelAtRef.current = now;
      const step = 4;
      const delta = e.deltaY < 0 ? step : -step;
      const next = Math.max(18, Math.min(128, previewSize + delta));
      if (next !== previewSize) {
        onPreviewSizeChange(next);
      }
      const rect = el.getBoundingClientRect();
      setWheelSizeBadge({ left: rect.left + rect.width / 2, top: rect.top - 6 });
      if (sizeBadgeTimerRef.current !== null) {
        window.clearTimeout(sizeBadgeTimerRef.current);
      }
      sizeBadgeTimerRef.current = window.setTimeout(() => {
        setWheelSizeBadge(null);
        sizeBadgeTimerRef.current = null;
      }, 850);
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => {
      el.removeEventListener("wheel", onWheel);
    };
  }, [previewSize, onPreviewSizeChange]);

  useEffect(() => {
    return () => {
      if (sizeBadgeTimerRef.current !== null) {
        window.clearTimeout(sizeBadgeTimerRef.current);
      }
    };
  }, []);

  useEffect(() => {
    const el = viewSwitchRef.current;
    if (!el) return;
    const modes: FontViewMode[] = ["list", "grid", "paged", "glyph"];
    const onWheel = (e: WheelEvent) => {
      if (e.deltaY === 0) return;
      e.preventDefault();
      e.stopPropagation();
      const now = Date.now();
      if (now - lastViewWheelAtRef.current < 120) return;
      lastViewWheelAtRef.current = now;
      const curIdx = Math.max(0, modes.indexOf(viewMode));
      const dir = e.deltaY > 0 ? 1 : -1;
      const nextMode = modes[(curIdx + dir + modes.length) % modes.length];
      if (nextMode !== viewMode) {
        onViewModeChange(nextMode);
      }
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  }, [viewMode, onViewModeChange]);

  useEffect(() => {
    if (!presetMenuOpen && !optionsMenuOpen) return;
    const onDown = (e: MouseEvent) => {
      const target = e.target as Node;
      if (presetMenuOpen && presetMenuRef.current && !presetMenuRef.current.contains(target)) {
        setPresetMenuOpen(false);
      }
      if (optionsMenuOpen && optionsMenuRef.current && !optionsMenuRef.current.contains(target)) {
        setOptionsMenuOpen(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setPresetMenuOpen(false);
        setOptionsMenuOpen(false);
      }
    };
    window.addEventListener("mousedown", onDown);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("mousedown", onDown);
      window.removeEventListener("keydown", onKey);
    };
  }, [presetMenuOpen, optionsMenuOpen]);

  const specimenPresets = [
    { label: t("toolbar.presetMixed"), text: t("toolbar.presetMixedText") },
    { label: t("toolbar.presetPoster"), text: t("toolbar.presetPosterText") },
    { label: t("toolbar.presetDigits"), text: t("toolbar.presetDigitsText") },
  ];

  return (
    <div data-app-toolbar className="shrink-0 bg-transparent">
      {/* Row 1: Collapses smoothly when scrolling down */}
      <div
        aria-hidden={hidden}
        className={cn(
          // 0fr→1fr animates the height. When hiding, visibility flips after the fade so
          // the hidden controls can't be focused; when showing it flips at once, so focus
          // (Ctrl+K) can land on the first frame.
          "grid bg-transparent duration-200 ease-out",
          hidden
            ? "invisible grid-rows-[0fr] opacity-0 [transition-property:grid-template-rows,opacity,visibility]"
            : "visible grid-rows-[1fr] opacity-100 [transition-property:grid-template-rows,opacity]"
        )}
      >
        <div className={cn("min-h-0", hidden && "overflow-hidden")}>
          <div className={cn("px-4 pt-2.5", filterBar ? "pb-1" : "pb-2")}>
            {/* Row 1: Mini-mode Search OR Full-mode Preview Text + Consolidated View & Utility Tools */}
            <div className="flex items-center gap-1.5">
            {miniMode ? (
              <div className="relative min-w-0 flex-1">
                <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" />
                <input
                  ref={searchInputRef}
                  value={searchQuery}
                  onChange={(e) => onSearchChange(e.target.value)}
                  onDoubleClick={() => {
                    if (searchQuery) onSearchChange("");
                  }}
                  placeholder={t("toolbar.searchPlaceholder")}
                  className={cn(
                    "peer h-8 w-full rounded-lg bg-muted/65 pl-8 text-[12.5px] text-foreground placeholder:text-muted-foreground/65 transition-colors focus:bg-card focus:ring-2 focus:ring-primary/25 focus:outline-none",
                    onOpenImageMatch ? "pr-20" : "pr-14"
                  )}
                />
                <div className="absolute right-1.5 top-1/2 flex -translate-y-1/2 items-center gap-1">
                  {searchQuery ? (
                    <button
                      type="button"
                      onClick={() => onSearchChange("")}
                      className="rounded-md p-0.5 text-muted-foreground hover:bg-accent hover:text-foreground"
                    >
                      <X className="h-3.5 w-3.5" />
                    </button>
                  ) : (
                    <kbd className="pointer-events-none rounded bg-background/70 px-1.5 py-0.5 font-mono text-[10px] text-muted-foreground/75 transition-opacity peer-focus:opacity-0">
                      Ctrl K
                    </kbd>
                  )}
                  {onOpenImageMatch && (
                    <button
                      type="button"
                      onClick={onOpenImageMatch}
                      title={t("toolbar.imageMatchTooltip")}
                      aria-label={t("toolbar.imageMatch")}
                      className="flex h-6 w-6 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
                    >
                      <ScanSearch className="h-3.5 w-3.5" />
                    </button>
                  )}
                </div>
              </div>
            ) : (
              <>
                <div ref={presetMenuRef} className="relative min-w-0 flex-1">
                  <button
                    type="button"
                    onClick={() => setPresetMenuOpen((v) => !v)}
                    title={t("toolbar.presetsTooltip")}
                    className={cn(
                      "absolute left-1.5 top-1/2 -translate-y-1/2 flex h-5 w-5 items-center justify-center rounded-md transition-colors",
                      presetMenuOpen
                        ? "bg-primary/15 text-primary"
                        : "text-muted-foreground/75 hover:bg-accent hover:text-foreground"
                    )}
                  >
                    <Sparkles className="h-3.5 w-3.5" />
                  </button>
                  <input
                    value={previewText}
                    onChange={(e) => onPreviewTextChange(e.target.value)}
                    onDoubleClick={() => {
                      if (previewText) onPreviewTextChange("");
                    }}
                    placeholder={t("toolbar.previewPlaceholder")}
                    className="h-8 w-full rounded-lg bg-muted/65 pl-8 pr-7 text-[12.5px] text-foreground placeholder:text-muted-foreground/65 transition-colors focus:bg-card focus:ring-2 focus:ring-primary/25 focus:outline-none"
                  />
                  {previewText && (
                    <button
                      type="button"
                      onClick={() => onPreviewTextChange("")}
                      className="absolute right-1.5 top-1/2 -translate-y-1/2 rounded-md p-0.5 text-muted-foreground/75 hover:bg-accent hover:text-foreground"
                    >
                      <X className="h-3.5 w-3.5" />
                    </button>
                  )}

                  {presetMenuOpen && (
                    <div className="popover-enter absolute left-0 top-[calc(100%+6px)] z-50 w-64 rounded-xl border border-border/65 bg-popover/95 p-1.5 shadow-popover-soft backdrop-blur-md space-y-0.5">
                      {specimenPresets.map((p) => {
                        const isPresetActive = previewText === p.text;
                        return (
                          <button
                            key={p.label}
                            type="button"
                            onClick={() => {
                              onPreviewTextChange(p.text);
                              setPresetMenuOpen(false);
                            }}
                            className={cn(
                              "flex w-full items-start justify-between gap-2 rounded-lg px-2.5 py-1.5 text-left transition-colors",
                              isPresetActive
                                ? "bg-primary/15 text-primary"
                                : "text-popover-foreground hover:bg-accent"
                            )}
                          >
                            <span className="min-w-0 flex-1">
                              <span
                                className={cn(
                                  "block truncate text-xs",
                                  isPresetActive && "font-medium"
                                )}
                              >
                                {p.label}
                              </span>
                              <span className="mt-0.5 block truncate text-[11px] text-muted-foreground/75">
                                {p.text}
                              </span>
                            </span>
                            {isPresetActive && <Check className="mt-0.5 h-3.5 w-3.5 shrink-0" />}
                          </button>
                        );
                      })}
                    </div>
                  )}
                </div>

                {/* Consolidated View & Utility Controls aligned flush with Row 1 preview input */}
                <div className="flex items-center gap-1 shrink-0">
                  {compareCount > 0 && (
                    <button
                      type="button"
                      onClick={onOpenCompare}
                      className="flex h-8 shrink-0 items-center gap-1 rounded-lg bg-primary/15 px-2 text-[12px] font-medium text-primary whitespace-nowrap hover:bg-primary/25 transition-colors"
                    >
                      <Columns2 className="h-3 w-3 shrink-0" />
                      <span>{t("toolbar.compareShort", { count: compareCount })}</span>
                    </button>
                  )}

                  {/* List / Grid / Paged / Glyph Switch */}
                  <div
                    ref={viewSwitchRef}
                    className="flex h-8 shrink-0 items-center gap-0.5 rounded-lg bg-muted/55 p-1"
                  >
                    <button
                      type="button"
                      onClick={() => onViewModeChange("list")}
                      title={t("toolbar.viewList")}
                      className={cn(
                        "flex h-6 w-6 items-center justify-center rounded-md transition-colors",
                        viewMode === "list"
                          ? "bg-card text-foreground shadow-card-rest"
                          : "text-muted-foreground hover:text-foreground"
                      )}
                    >
                      <List className="h-3.5 w-3.5" />
                    </button>
                    <button
                      type="button"
                      onClick={() => onViewModeChange("grid")}
                      title={t("toolbar.viewGrid")}
                      className={cn(
                        "flex h-6 w-6 items-center justify-center rounded-md transition-colors",
                        viewMode === "grid"
                          ? "bg-card text-foreground shadow-card-rest"
                          : "text-muted-foreground hover:text-foreground"
                      )}
                    >
                      <LayoutGrid className="h-3.5 w-3.5" />
                    </button>
                    <button
                      type="button"
                      onClick={() => onViewModeChange("paged")}
                      title={t("toolbar.viewPaged")}
                      className={cn(
                        "flex h-6 w-6 items-center justify-center rounded-md transition-colors",
                        viewMode === "paged"
                          ? "bg-card text-foreground shadow-card-rest"
                          : "text-muted-foreground hover:text-foreground"
                      )}
                    >
                      <BookOpen className="h-3.5 w-3.5" />
                    </button>
                    <button
                      type="button"
                      onClick={() => onViewModeChange("glyph")}
                      title={t("toolbar.viewGlyph")}
                      className={cn(
                        "flex h-6 w-6 items-center justify-center rounded-md transition-colors",
                        viewMode === "glyph"
                          ? "bg-card text-foreground shadow-card-rest"
                          : "text-muted-foreground hover:text-foreground"
                      )}
                    >
                      <Grid3x3 className="h-3.5 w-3.5" />
                    </button>
                  </div>

                  {/* Unified Utility & Inspector Pill: Magnifier + Display/Sort Options + Right Panel */}
                  <div className="flex h-8 shrink-0 items-center gap-0.5 rounded-lg bg-muted/55 p-1">
                    <button
                      type="button"
                      data-loupe-toggle
                      onClick={onToggleMagnifier}
                      title={t("loupe.toggleTooltip")}
                      aria-label={t("loupe.btn")}
                      aria-pressed={magnifierMode}
                      className={cn(
                        "flex h-6 w-6 items-center justify-center rounded-md transition-colors",
                        magnifierMode
                          ? "bg-card text-foreground shadow-card-rest"
                          : "text-muted-foreground hover:text-foreground"
                      )}
                    >
                      <ZoomIn className="h-3.5 w-3.5" />
                    </button>

                    <div ref={optionsMenuRef} className="relative shrink-0">
                      <button
                        ref={optionsBtnRef}
                        type="button"
                        onClick={() => setOptionsMenuOpen((v) => !v)}
                        title={t("toolbar.viewOptionsTooltip")}
                        aria-label={t("toolbar.viewOptions")}
                        className={cn(
                          "flex h-6 shrink-0 items-center gap-0.5 rounded-md px-1.5 text-[12px] font-medium whitespace-nowrap transition-colors",
                          optionsMenuOpen
                            ? "bg-card text-foreground shadow-card-rest"
                            : "text-muted-foreground hover:text-foreground"
                        )}
                      >
                        <SlidersHorizontal className="h-3.5 w-3.5 shrink-0" />
                        <ChevronDown
                          className={cn(
                            "h-3 w-3 shrink-0 opacity-60 transition-transform duration-150",
                            optionsMenuOpen && "rotate-180 opacity-100"
                          )}
                        />
                      </button>
                      {wheelSizeBadge &&
                        typeof document !== "undefined" &&
                        createPortal(
                          <div
                            style={{ left: wheelSizeBadge.left, top: wheelSizeBadge.top }}
                            className="pointer-events-none fixed z-[120] -translate-x-1/2 -translate-y-full rounded-md border border-border/65 bg-popover/95 px-2 py-0.5 font-mono text-[11px] font-medium tabular-nums text-foreground shadow-popover-soft backdrop-blur-md"
                          >
                            {previewSize}px
                          </div>,
                          document.body
                        )}

                      {optionsMenuOpen && (
                        <div className="popover-enter absolute right-0 top-[calc(100%+8px)] z-50 w-60 rounded-xl border border-border/65 bg-popover/95 p-3 shadow-popover-soft backdrop-blur-md space-y-3">
                          {/* Preview font size */}
                          <div className="space-y-2">
                            <div className="flex items-center justify-between">
                              <span className="text-[11.5px] font-medium text-muted-foreground">
                                {t("toolbar.fontSize")}
                              </span>
                              <button
                                type="button"
                                onDoubleClick={() => onPreviewSizeChange(32)}
                                title={t("toolbar.fontSizeDoubleClickHint")}
                                className="rounded bg-muted/70 px-1.5 py-0.5 font-mono text-[11px] font-medium tabular-nums text-foreground transition-colors hover:bg-accent"
                              >
                                {previewSize}px
                              </button>
                            </div>
                            <div className="relative pt-1">
                              {sizeDragging && (
                                <span
                                  style={{
                                    left: `calc(${((previewSize - 18) / (128 - 18)) * 100}% )`,
                                  }}
                                  className="pointer-events-none absolute -top-5 -translate-x-1/2 rounded-md bg-primary px-1.5 py-0.5 font-mono text-[10.5px] font-medium text-primary-foreground shadow-sm tabular-nums"
                                >
                                  {previewSize}px
                                </span>
                              )}
                              <input
                                type="range"
                                min={18}
                                max={128}
                                value={previewSize}
                                title={t("toolbar.fontSizeDoubleClickHint")}
                                onChange={(e) => onPreviewSizeChange(Number(e.target.value))}
                                onDoubleClick={() => onPreviewSizeChange(32)}
                                onPointerDown={() => setSizeDragging(true)}
                                onPointerUp={() => setSizeDragging(false)}
                                onPointerCancel={() => setSizeDragging(false)}
                                onBlur={() => setSizeDragging(false)}
                                className="h-1 w-full cursor-pointer accent-[hsl(var(--primary))]"
                              />
                            </div>
                            <div className="grid grid-cols-5 gap-0.5 rounded-lg bg-muted/55 p-0.5">
                              {[24, 40, 64, 96, 128].map((sz) => (
                                <button
                                  key={sz}
                                  type="button"
                                  onClick={() => onPreviewSizeChange(sz)}
                                  className={cn(
                                    "rounded-md py-1 font-mono text-[11.5px] tabular-nums transition-colors",
                                    previewSize === sz
                                      ? "bg-card text-foreground font-medium shadow-card-rest"
                                      : "text-muted-foreground hover:text-foreground"
                                  )}
                                >
                                  {sz}
                                </button>
                              ))}
                            </div>
                          </div>

                          <div className="h-px bg-border/65" />

                          {/* Display & Tools */}
                          <div className="space-y-1.5">
                            <div className="text-[11.5px] font-medium text-muted-foreground">
                              {t("toolbar.displayTitle")}
                            </div>

                            {/* Group by Family */}
                            <div className="rounded-lg bg-muted/45 p-1 space-y-1">
                              <button
                                type="button"
                                onClick={onToggleGroupByFamily}
                                className="flex w-full items-center justify-between rounded-md px-2 py-1.5 text-xs text-popover-foreground transition-colors hover:bg-accent/70"
                              >
                                <span className="flex items-center gap-2 font-medium">
                                  <Layers className="h-3.5 w-3.5 text-muted-foreground" />
                                  <span>{t("toolbar.groupFamily")}</span>
                                </span>
                                <span
                                  className={cn(
                                    "inline-flex h-4 w-7 shrink-0 items-center rounded-full transition-colors",
                                    groupByFamily ? "bg-primary" : "bg-muted-foreground/25"
                                  )}
                                >
                                  <span
                                    className={cn(
                                      "h-3 w-3 rounded-full bg-white shadow-sm transition-transform",
                                      groupByFamily ? "translate-x-[14px]" : "translate-x-[2px]"
                                    )}
                                  />
                                </span>
                              </button>

                              {groupByFamily && (onExpandAllFamilies || onCollapseAllFamilies) && (
                                <div className="grid grid-cols-2 gap-1 px-1 pb-0.5">
                                  {onExpandAllFamilies && (
                                    <button
                                      type="button"
                                      onClick={() => {
                                        onExpandAllFamilies();
                                        setOptionsMenuOpen(false);
                                      }}
                                      className="rounded-md bg-background/70 px-2 py-1 text-[11.5px] text-muted-foreground hover:bg-card hover:text-foreground transition-colors"
                                    >
                                      {t("family.expandAll")}
                                    </button>
                                  )}
                                  {onCollapseAllFamilies && (
                                    <button
                                      type="button"
                                      onClick={() => {
                                        onCollapseAllFamilies();
                                        setOptionsMenuOpen(false);
                                      }}
                                      className="rounded-md bg-background/70 px-2 py-1 text-[11.5px] text-muted-foreground hover:bg-card hover:text-foreground transition-colors"
                                    >
                                      {t("family.collapseAll")}
                                    </button>
                                  )}
                                </div>
                              )}
                            </div>

                            {/* Side-by-side Compare */}
                            <button
                              type="button"
                              onClick={() => {
                                setOptionsMenuOpen(false);
                                onOpenCompare();
                              }}
                              className="flex w-full items-center justify-between rounded-lg bg-muted/45 px-3 py-2 text-xs text-popover-foreground hover:bg-accent/70 transition-colors"
                            >
                              <span className="flex items-center gap-2 font-medium">
                                <Columns2 className="h-3.5 w-3.5 text-muted-foreground" />
                                <span>
                                  {compareCount > 0
                                    ? t("toolbar.compareBtn", { count: compareCount })
                                    : t("toolbar.compareEmpty")}
                                </span>
                              </span>
                              {compareCount > 0 && (
                                <span className="rounded bg-primary/15 px-1.5 py-0.5 font-mono text-[11px] font-medium text-primary tabular-nums">
                                  {compareCount}
                                </span>
                              )}
                            </button>
                          </div>
                        </div>
                      )}
                    </div>

                    <span className="mx-0.5 h-3.5 w-px bg-border/70" />

                    <button
                      type="button"
                      onClick={onToggleRightPanel}
                      title={
                        rightPanelOpen
                          ? `${t("inspector.collapse")} (Ctrl+\\)`
                          : `${t("inspector.expand")} (Ctrl+\\)`
                      }
                      aria-label={t("toolbar.toggleRightPanel")}
                      aria-pressed={rightPanelOpen}
                      className={cn(
                        "flex h-6 w-6 shrink-0 items-center justify-center rounded-md transition-colors",
                        rightPanelOpen
                          ? "bg-card text-foreground shadow-card-rest"
                          : "text-muted-foreground hover:bg-accent hover:text-foreground"
                      )}
                    >
                      {rightPanelOpen ? (
                        <ChevronRight className="h-3.5 w-3.5" />
                      ) : (
                        <ChevronLeft className="h-3.5 w-3.5" />
                      )}
                    </button>
                  </div>
                </div>
              </>
            )}
            </div>
          </div>
        </div>
      </div>

      {/* Row 2: Dedicated Full-Width Filter Row — stays pinned at top while scrolling */}
      {filterBar && (
        <div
          className={cn(
            "px-4 transition-[padding,border-color] duration-200",
            hidden ? "py-1.5 border-b border-border/50" : "pt-1 pb-2"
          )}
        >
          {filterBar}
        </div>
      )}
    </div>
  );
};
