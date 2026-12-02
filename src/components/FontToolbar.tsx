import React, { useEffect, useRef, useState } from "react";
import {
  BookOpen,
  Check,
  ChevronDown,
  Layers,
  LayoutGrid,
  List,
  MousePointerClick,
  PanelRightClose,
  PanelRightOpen,
  Radar,
  Search,
  Sparkles,
  X,
  ZoomIn,
} from "lucide-react";
import type { FontViewMode, TargetAppInfo } from "../types";
import { useI18n } from "../lib/i18n";
import { cn } from "../lib/utils";

export const DIRECT_BRIDGE_APPS = new Set([
  "photoshop",
  "illustrator",
  "indesign",
  "coreldraw",
  "aftereffects",
  "powerpoint",
  "wps",
  "word",
]);

export const TargetAppIcon: React.FC<{ kind: string; className?: string }> = ({
  kind,
  className,
}) => {
  const k = kind.toLowerCase();
  if (k === "photoshop") {
    return (
      <span
        className={cn(
          "inline-flex h-4 w-4 shrink-0 items-center justify-center rounded-[4px] border border-[#31A8FF]/70 bg-[#001E36] text-[8.5px] font-bold tracking-tighter text-[#31A8FF]",
          className
        )}
      >
        Ps
      </span>
    );
  }
  if (k === "illustrator") {
    return (
      <span
        className={cn(
          "inline-flex h-4 w-4 shrink-0 items-center justify-center rounded-[4px] border border-[#FF9A00]/70 bg-[#330000] text-[8.5px] font-bold tracking-tighter text-[#FF9A00]",
          className
        )}
      >
        Ai
      </span>
    );
  }
  if (k === "powerpoint") {
    return (
      <span
        className={cn(
          "inline-flex h-4 w-4 shrink-0 items-center justify-center rounded-[4px] bg-[#C43E1C] text-[9px] font-bold text-white shadow-xs",
          className
        )}
      >
        P
      </span>
    );
  }
  if (k === "wps") {
    return (
      <span
        className={cn(
          "inline-flex h-4 w-4 shrink-0 items-center justify-center rounded-[4px] bg-[#E32929] text-[8.5px] font-bold text-white",
          className
        )}
      >
        W
      </span>
    );
  }
  if (k === "figma") {
    return (
      <span
        className={cn(
          "inline-flex h-4 w-4 shrink-0 items-center justify-center rounded-[4px] border border-border/80 bg-[#1E1E1E]",
          className
        )}
      >
        <svg viewBox="0 0 16 24" className="h-2.5 w-2.5">
          <path d="M4 24a4 4 0 0 0 4-4v-4H4a4 4 0 0 0 0 8Z" fill="#0ACF83" />
          <path d="M0 12a4 4 0 0 1 4-4h4v8H4a4 4 0 0 1-4-4Z" fill="#A259FF" />
          <path d="M0 4a4 4 0 0 1 4-4h4v8H4a4 4 0 0 1-4-4Z" fill="#F24E1E" />
          <path d="M8 0h4a4 4 0 1 1 0 8H8V0Z" fill="#FF7262" />
          <path d="M16 12a4 4 0 1 1-8 0 4 4 0 0 1 8 0Z" fill="#1ABCFE" />
        </svg>
      </span>
    );
  }
  if (k === "indesign") {
    return (
      <span
        className={cn(
          "inline-flex h-4 w-4 shrink-0 items-center justify-center rounded-[4px] border border-[#FF3366]/70 bg-[#49021F] text-[8.5px] font-bold text-[#FF3366]",
          className
        )}
      >
        Id
      </span>
    );
  }
  if (k === "sketch") {
    return (
      <span
        className={cn(
          "inline-flex h-4 w-4 shrink-0 items-center justify-center rounded-[4px] border border-[#FDB300]/50 bg-[#231B07]",
          className
        )}
      >
        <svg viewBox="0 0 16 16" className="h-2.5 w-2.5">
          <polygon points="8,14 1,6 4,2 12,2 15,6" fill="#FDB300" />
        </svg>
      </span>
    );
  }
  if (k === "jianying") {
    return (
      <span
        className={cn(
          "inline-flex h-4 w-4 shrink-0 items-center justify-center rounded-[4px] border border-zinc-600 bg-zinc-900 text-[8.5px] font-bold text-white",
          className
        )}
      >
        剪
      </span>
    );
  }
  if (k === "coreldraw") {
    return (
      <span
        className={cn(
          "inline-flex h-4 w-4 shrink-0 items-center justify-center rounded-[4px] border border-[#43B02A]/70 bg-[#0E2A0A] text-[7px] font-bold tracking-tight text-[#43B02A]",
          className
        )}
      >
        Cdr
      </span>
    );
  }
  if (k === "aftereffects") {
    return (
      <span
        className={cn(
          "inline-flex h-4 w-4 shrink-0 items-center justify-center rounded-[4px] border border-[#9999FF]/70 bg-[#00005B] text-[8.5px] font-bold tracking-tighter text-[#9999FF]",
          className
        )}
      >
        Ae
      </span>
    );
  }
  if (k === "premiere") {
    return (
      <span
        className={cn(
          "inline-flex h-4 w-4 shrink-0 items-center justify-center rounded-[4px] border border-[#9999FF]/70 bg-[#00005B] text-[8.5px] font-bold tracking-tighter text-[#9999FF]",
          className
        )}
      >
        Pr
      </span>
    );
  }
  if (k === "affinity") {
    return (
      <span
        className={cn(
          "inline-flex h-4 w-4 shrink-0 items-center justify-center rounded-[4px] border border-sky-400/60 bg-[#0B2239] text-[8.5px] font-bold tracking-tighter text-sky-400",
          className
        )}
      >
        Af
      </span>
    );
  }
  if (k === "word") {
    return (
      <span
        className={cn(
          "inline-flex h-4 w-4 shrink-0 items-center justify-center rounded-[4px] bg-[#2B579A] text-[9px] font-bold text-white",
          className
        )}
      >
        W
      </span>
    );
  }
  if (k === "c4d") {
    return (
      <span
        className={cn(
          "inline-flex h-4 w-4 shrink-0 items-center justify-center rounded-[4px] border border-blue-400/60 bg-[#0F1D3A] text-[7.5px] font-bold text-blue-400",
          className
        )}
      >
        3D
      </span>
    );
  }
  if (k === "keynote") {
    return (
      <span
        className={cn(
          "inline-flex h-4 w-4 shrink-0 items-center justify-center rounded-[4px] bg-sky-600 text-[8px] font-bold text-white",
          className
        )}
      >
        Kn
      </span>
    );
  }
  return (
    <span
      className={cn(
        "inline-flex h-4 w-4 shrink-0 items-center justify-center rounded-[4px] border border-border bg-surface text-muted-foreground",
        className
      )}
    >
      <Radar className="h-2.5 w-2.5" />
    </span>
  );
};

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
  sortMode: "name" | "recent" | "popular" | "size" | "weight";
  onSortModeChange: (s: "name" | "recent" | "popular" | "size" | "weight") => void;
  targetApp: TargetAppInfo;
  targetMode: string;
  onTargetModeChange: (mode: string) => void;
  clickToApply: boolean;
  onToggleClickToApply: () => void;
  magnifierMode: boolean;
  magnifierZoom: number;
  onToggleMagnifier: () => void;
  onChangeMagnifierZoom: (z: number) => void;
  rightPanelOpen: boolean;
  onToggleRightPanel: () => void;
  groupByFamily: boolean;
  onToggleGroupByFamily: () => void;
  compareCount: number;
  onOpenCompare: () => void;
  miniMode: boolean;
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
  sortMode,
  onSortModeChange,
  targetApp,
  targetMode,
  onTargetModeChange,
  clickToApply,
  onToggleClickToApply,
  magnifierMode,
  magnifierZoom,
  onToggleMagnifier,
  onChangeMagnifierZoom,
  rightPanelOpen,
  onToggleRightPanel,
  groupByFamily,
  onToggleGroupByFamily,
  compareCount,
  onOpenCompare,
  miniMode,
}) => {
  const { t } = useI18n();
  const [targetMenuOpen, setTargetMenuOpen] = useState(false);
  const targetMenuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!targetMenuOpen) return;
    const onDown = (e: MouseEvent) => {
      if (targetMenuRef.current && !targetMenuRef.current.contains(e.target as Node)) {
        setTargetMenuOpen(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setTargetMenuOpen(false);
    };
    window.addEventListener("mousedown", onDown);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("mousedown", onDown);
      window.removeEventListener("keydown", onKey);
    };
  }, [targetMenuOpen]);

  const lockPrefix = t("toolbar.targetLockPrefix");
  const targetOptions: Array<{
    value: string;
    name: string;
    group?: "design" | "motion" | "office";
    mode?: "direct" | "activate";
  }> = [
    { value: "auto", name: t("toolbar.targetAuto") },
    { value: "photoshop", name: "Photoshop", group: "design", mode: "direct" },
    { value: "illustrator", name: "Illustrator", group: "design", mode: "direct" },
    { value: "indesign", name: "InDesign", group: "design", mode: "direct" },
    { value: "coreldraw", name: "CorelDRAW", group: "design", mode: "direct" },
    { value: "affinity", name: "Affinity", group: "design", mode: "activate" },
    { value: "figma", name: "Figma", group: "design", mode: "activate" },
    { value: "sketch", name: "Sketch", group: "design", mode: "activate" },
    { value: "aftereffects", name: "After Effects", group: "motion", mode: "direct" },
    { value: "premiere", name: "Premiere Pro", group: "motion", mode: "activate" },
    { value: "jianying", name: "剪映 / CapCut", group: "motion", mode: "activate" },
    { value: "c4d", name: "Cinema 4D / Blender", group: "motion", mode: "activate" },
    { value: "powerpoint", name: "PowerPoint", group: "office", mode: "direct" },
    { value: "wps", name: "WPS 演示", group: "office", mode: "direct" },
    { value: "word", name: "Word / WPS 文字", group: "office", mode: "direct" },
  ];

  const specimenPresets = [
    { label: t("toolbar.presetMixed"), text: t("toolbar.presetMixedText") },
    { label: t("toolbar.presetPoster"), text: t("toolbar.presetPosterText") },
    { label: t("toolbar.presetDigits"), text: t("toolbar.presetDigitsText") },
  ];

  const activeTargetLabel =
    targetMode === "auto"
      ? targetApp.appKind !== "unknown"
        ? targetApp.displayLabel
        : t("toolbar.targetUnknown")
      : targetOptions.find((o) => o.value === targetMode)?.name || targetMode;

  const effectiveAppKind =
    targetMode === "auto" ? targetApp.appKind : targetMode;

  const isTargetReady =
    targetMode !== "auto" || (targetApp.appKind !== "unknown" && !!targetApp.processName);

  return (
    <div className="shrink-0 border-b border-border bg-surface/40 px-3 py-2.5 space-y-2">
      {/* Row 1: Search + Target App Capsule */}
      <div className="flex flex-wrap items-center gap-2">
        <div className="relative flex-1 min-w-[200px]">
          <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" />
          <input
            ref={searchInputRef}
            value={searchQuery}
            onChange={(e) => onSearchChange(e.target.value)}
            placeholder={t("toolbar.searchPlaceholder")}
            className="h-8 w-full rounded-md border border-border bg-background pl-8 pr-14 text-[12.5px] text-foreground placeholder:text-muted-foreground/65 focus:border-primary focus:outline-none"
          />
          {searchQuery ? (
            <button
              type="button"
              onClick={() => onSearchChange("")}
              className="absolute right-2 top-1/2 -translate-y-1/2 rounded p-0.5 text-muted-foreground hover:bg-accent hover:text-foreground"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          ) : (
            <kbd className="pointer-events-none absolute right-2 top-1/2 -translate-y-1/2 rounded border border-border bg-surface px-1 py-px font-mono text-[10px] text-muted-foreground">
              Ctrl K
            </kbd>
          )}
        </div>

        {/* Target App Switcher + Click-to-apply toggle */}
        <div className="flex items-center gap-1.5">
          <div ref={targetMenuRef} className="relative">
            <button
              type="button"
              data-target-dropdown-trigger
              onClick={() => setTargetMenuOpen((v) => !v)}
              title={
                targetApp.windowTitle
                  ? t("toolbar.targetTooltipWindow", { title: targetApp.windowTitle })
                  : t("toolbar.targetTooltipDefault")
              }
              className={cn(
                "flex h-8 items-center gap-1.5 rounded-md border px-2 text-xs transition-colors",
                isTargetReady
                  ? "border-border bg-card text-foreground hover:border-foreground/25"
                  : "border-border bg-card text-muted-foreground hover:border-foreground/25 hover:text-foreground"
              )}
            >
              <div className="relative flex items-center">
                <TargetAppIcon kind={effectiveAppKind} />
                {isTargetReady && (
                  <span className="absolute -right-0.5 -top-0.5 h-2 w-2 rounded-full bg-emerald-500 ring-2 ring-background" />
                )}
              </div>
              <span className="max-w-[165px] truncate font-medium text-foreground">
                {targetMode === "auto"
                  ? `${t("toolbar.targetPrefix")}: ${activeTargetLabel}`
                  : `${lockPrefix}: ${activeTargetLabel}`}
              </span>
              <ChevronDown
                className={cn(
                  "h-3.5 w-3.5 text-muted-foreground transition-transform duration-150",
                  targetMenuOpen && "rotate-180 text-foreground"
                )}
              />
            </button>

            {targetMenuOpen && (
              <div
                data-target-dropdown-menu
                className="absolute right-0 top-[calc(100%+6px)] z-50 w-68 max-h-80 overflow-y-auto rounded-lg border border-border bg-popover/95 p-1 shadow-popover-soft backdrop-blur-md"
              >
                {targetOptions.map((opt, idx) => {
                  const isAuto = opt.value === "auto";
                  const selected = targetMode === opt.value;
                  const iconKind = isAuto ? targetApp.appKind : opt.value;
                  const prevGroup = idx > 0 ? targetOptions[idx - 1].group : undefined;
                  const showGroupHeader = Boolean(opt.group && opt.group !== prevGroup);
                  const groupLabel =
                    opt.group === "design"
                      ? t("toolbar.groupDesign")
                      : opt.group === "motion"
                        ? t("toolbar.groupMotion")
                        : opt.group === "office"
                          ? t("toolbar.groupOffice")
                          : "";
                  return (
                    <React.Fragment key={opt.value}>
                      {showGroupHeader && (
                        <>
                          <div className="my-1 h-px bg-border/80" />
                          <div className="px-2 py-0.5 text-[10px] font-medium uppercase tracking-wider text-muted-foreground/80">
                            {groupLabel}
                          </div>
                        </>
                      )}
                      <button
                        type="button"
                        onClick={() => {
                          onTargetModeChange(opt.value);
                          setTargetMenuOpen(false);
                        }}
                        className={cn(
                          "flex w-full items-center justify-between gap-2 rounded-md px-2 py-1.5 text-left text-xs transition-colors",
                          selected
                            ? "bg-primary/15 text-foreground font-medium"
                            : "text-popover-foreground hover:bg-accent"
                        )}
                      >
                        <div className="flex items-center gap-2 min-w-0">
                          <TargetAppIcon kind={iconKind} />
                          <div className="min-w-0">
                            <div className="truncate">
                              {isAuto ? opt.name : opt.name}
                            </div>
                            {isAuto && targetApp.appKind !== "unknown" && (
                              <div className="truncate text-[10px] text-emerald-500">
                                {targetApp.displayLabel}
                              </div>
                            )}
                          </div>
                        </div>
                        <div className="flex items-center gap-1.5 shrink-0">
                          {opt.mode && (
                            <span
                              className={cn(
                                "rounded px-1 py-px text-[9.5px]",
                                opt.mode === "direct"
                                  ? "bg-emerald-500/12 text-emerald-500"
                                  : "bg-muted text-muted-foreground"
                              )}
                            >
                              {opt.mode === "direct"
                                ? t("toolbar.modeDirect")
                                : t("toolbar.modeActivate")}
                            </span>
                          )}
                          {selected && (
                            <Check className="h-3.5 w-3.5 shrink-0 text-primary" />
                          )}
                        </div>
                      </button>
                    </React.Fragment>
                  );
                })}
              </div>
            )}
          </div>

          <button
            type="button"
            onClick={onToggleClickToApply}
            title={t("toolbar.clickToApplyTooltip")}
            className={cn(
              "flex h-8 items-center gap-1 rounded-md border px-2.5 text-xs font-medium transition-colors",
              clickToApply
                ? "border-foreground/25 bg-accent text-foreground"
                : "border-border bg-card text-muted-foreground hover:text-foreground"
            )}
          >
            <MousePointerClick className="h-3.5 w-3.5" />
            {!miniMode && <span>{t("toolbar.clickToApply")}</span>}
          </button>
        </div>
      </div>

      {/* Row 2: Live Specimen Preview Text & Size Slider */}
      {!miniMode && (
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-1 items-center gap-1.5 min-w-[220px]">
            <div className="relative flex-1">
              <Sparkles className="pointer-events-none absolute left-2.5 top-1/2 h-3 w-3 -translate-y-1/2 text-muted-foreground/70" />
              <input
                value={previewText}
                onChange={(e) => onPreviewTextChange(e.target.value)}
                placeholder={t("toolbar.previewPlaceholder")}
                className="h-7 w-full rounded-md border border-border bg-background/80 pl-7 pr-2 text-xs text-foreground placeholder:text-muted-foreground/60 focus:border-primary focus:outline-none"
              />
            </div>
            <div className="hidden xl:flex items-center gap-1">
              {specimenPresets.map((p) => (
                <button
                  key={p.label}
                  type="button"
                  onClick={() => onPreviewTextChange(p.text)}
                  className="rounded border border-border bg-card px-2 py-1 text-[11px] text-muted-foreground transition hover:bg-accent hover:text-foreground"
                >
                  {p.label}
                </button>
              ))}
            </div>
          </div>

          <div className="flex items-center gap-2.5">
            {/* Font size slider */}
            <div className="flex items-center gap-1.5">
              <span className="text-[11px] text-muted-foreground">
                {t("toolbar.fontSize")}
              </span>
              <input
                type="range"
                min={18}
                max={64}
                value={previewSize}
                onChange={(e) => onPreviewSizeChange(Number(e.target.value))}
                className="h-1 w-24 accent-[hsl(var(--primary))] cursor-pointer"
              />
              <span className="w-8 text-right font-mono text-[11px] tabular-nums text-muted-foreground">
                {previewSize}px
              </span>
            </div>

            <div className="h-3.5 w-px bg-border" />

            {/* Sort selector */}
            <select
              value={sortMode}
              onChange={(e) =>
                onSortModeChange(
                  e.target.value as "name" | "recent" | "popular" | "size" | "weight"
                )
              }
              className="h-7 rounded-md border border-border bg-card px-2 text-xs text-foreground focus:outline-none"
            >
              <option value="name" className="bg-popover text-popover-foreground">
                {t("toolbar.sortName")}
              </option>
              <option value="recent" className="bg-popover text-popover-foreground">
                {t("toolbar.sortRecent")}
              </option>
              <option value="popular" className="bg-popover text-popover-foreground">
                {t("toolbar.sortPopular")}
              </option>
              <option value="size" className="bg-popover text-popover-foreground">
                {t("toolbar.sortSize")}
              </option>
              <option value="weight" className="bg-popover text-popover-foreground">
                {t("toolbar.sortWeight")}
              </option>
            </select>

            <button
              type="button"
              onClick={onOpenCompare}
              className={cn(
                "flex items-center gap-1 rounded-md border px-2 py-1 text-[11px] transition-colors",
                compareCount > 0
                  ? "border-foreground/25 bg-accent text-foreground font-medium"
                  : "border-border bg-card text-muted-foreground hover:text-foreground"
              )}
            >
              <span>
                {compareCount > 0
                  ? t("toolbar.compareBtn", { count: compareCount })
                  : t("toolbar.compareEmpty")}
              </span>
            </button>

            {/* List / Grid / Paged Switch */}
            <div className="flex items-center rounded-md border border-border bg-card p-0.5">
              <button
                type="button"
                onClick={() => onViewModeChange("list")}
                title={t("toolbar.viewList")}
                className={cn(
                  "rounded p-1 transition-colors",
                  viewMode === "list"
                    ? "bg-accent text-foreground"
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
                  "rounded p-1 transition-colors",
                  viewMode === "grid"
                    ? "bg-accent text-foreground"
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
                  "rounded p-1 transition-colors",
                  viewMode === "paged"
                    ? "bg-accent text-foreground"
                    : "text-muted-foreground hover:text-foreground"
                )}
              >
                <BookOpen className="h-3.5 w-3.5" />
              </button>
            </div>

            {/* Magnifier Toggle (Icon-only) */}
            <div className="flex items-center rounded-md border border-border bg-card p-0.5">
              <button
                type="button"
                data-loupe-toggle
                onClick={onToggleMagnifier}
                title={t("loupe.toggleTooltip")}
                aria-label={t("loupe.btn")}
                className={cn(
                  "flex h-6 w-6 items-center justify-center rounded transition-colors",
                  magnifierMode
                    ? "bg-accent text-foreground"
                    : "text-muted-foreground hover:text-foreground"
                )}
              >
                <ZoomIn className="h-3.5 w-3.5" />
              </button>
              {magnifierMode && (
                <select
                  value={magnifierZoom}
                  onChange={(e) => onChangeMagnifierZoom(Number(e.target.value))}
                  className="bg-transparent px-1 font-mono text-[11px] text-foreground focus:outline-none"
                >
                  <option value={2} className="bg-popover text-popover-foreground">2x</option>
                  <option value={3} className="bg-popover text-popover-foreground">3x</option>
                  <option value={4} className="bg-popover text-popover-foreground">4x</option>
                </select>
              )}
            </div>

            {/* Auto-group Font Families Toggle */}
            <button
              type="button"
              onClick={onToggleGroupByFamily}
              title={t("toolbar.groupFamilyTooltip")}
              className={cn(
                "flex items-center gap-1 rounded-md border px-2 py-1 text-[11px] transition-colors",
                groupByFamily
                  ? "border-foreground/25 bg-accent text-foreground font-medium"
                  : "border-border bg-card text-muted-foreground hover:text-foreground"
              )}
            >
              <Layers className="h-3.5 w-3.5" />
              <span className="hidden xl:inline">{t("toolbar.groupFamily")}</span>
            </button>

            {/* Right Inspector Column Toggle */}
            <button
              type="button"
              onClick={onToggleRightPanel}
              title={
                rightPanelOpen
                  ? `${t("inspector.collapse")} (Ctrl+\\)`
                  : `${t("inspector.expand")} (Ctrl+\\)`
              }
              className={cn(
                "flex h-7 w-7 items-center justify-center rounded-md border transition-colors",
                rightPanelOpen
                  ? "border-foreground/25 bg-accent text-foreground"
                  : "border-border bg-card text-muted-foreground hover:text-foreground"
              )}
            >
              {rightPanelOpen ? (
                <PanelRightClose className="h-3.5 w-3.5" />
              ) : (
                <PanelRightOpen className="h-3.5 w-3.5" />
              )}
            </button>
          </div>
        </div>
      )}
    </div>
  );
};
