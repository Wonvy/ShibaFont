import React, { useEffect, useRef, useState } from "react";
import {
  BookOpen,
  Check,
  ChevronDown,
  Columns2,
  Filter,
  Grid3x3,
  Layers,
  LayoutGrid,
  List,
  MousePointerClick,
  PanelRightClose,
  PanelRightOpen,
  Radar,
  Search,
  SlidersHorizontal,
  Sparkles,
  X,
  ZoomIn,
} from "lucide-react";
import type { FontSortMode, FontViewMode, TargetAppInfo } from "../types";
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

export const TARGET_APP_LABELS: Record<string, string> = {
  photoshop: "Photoshop",
  illustrator: "Illustrator",
  indesign: "InDesign",
  coreldraw: "CorelDRAW",
  affinity: "Affinity",
  figma: "Figma",
  sketch: "Sketch",
  aftereffects: "After Effects",
  premiere: "Premiere Pro",
  jianying: "剪映 / CapCut",
  c4d: "Cinema 4D / Blender",
  powerpoint: "PowerPoint",
  wps: "WPS 演示",
  word: "Word / WPS 文字",
  keynote: "Keynote",
};

export function resolveTargetAppDisplay(
  targetApp?: TargetAppInfo | null,
  targetMode?: string
): { kind: string; isKnown: boolean; label: string } {
  const kind =
    !targetMode || targetMode === "auto"
      ? targetApp?.appKind || "unknown"
      : targetMode;
  const isKnown = Boolean(kind && kind !== "unknown");
  const label = isKnown
    ? TARGET_APP_LABELS[kind] || targetApp?.displayLabel || kind
    : "";
  return { kind, isKnown, label };
}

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
          "inline-flex h-4 w-4 shrink-0 items-center justify-center rounded-[4px] bg-[#C43E1C] text-[9px] font-bold text-white shadow-sm",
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
  if (k === "xd") {
    return (
      <span
        className={cn(
          "inline-flex h-4 w-4 shrink-0 items-center justify-center rounded-[4px] border border-[#FF61F6]/70 bg-[#470137] text-[8.5px] font-bold tracking-tighter text-[#FF61F6]",
          className
        )}
      >
        Xd
      </span>
    );
  }
  if (k === "pdf") {
    return (
      <span
        className={cn(
          "inline-flex h-4 w-4 shrink-0 items-center justify-center rounded-[4px] bg-[#DC2626] text-[6.5px] font-bold tracking-tight text-white",
          className
        )}
      >
        PDF
      </span>
    );
  }
  if (k === "svg") {
    return (
      <span
        className={cn(
          "inline-flex h-4 w-4 shrink-0 items-center justify-center rounded-[4px] bg-[#D97706] text-[6.5px] font-bold tracking-tight text-white",
          className
        )}
      >
        SVG
      </span>
    );
  }
  if (k === "web") {
    return (
      <span
        className={cn(
          "inline-flex h-4 w-4 shrink-0 items-center justify-center rounded-[4px] bg-[#2563EB] text-[6.5px] font-bold tracking-tight text-white",
          className
        )}
      >
        CSS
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

export function inferAppKindFromFileName(fileName: string): string {
  const lower = fileName.trim().toLowerCase();
  const dotIdx = lower.lastIndexOf(".");
  if (dotIdx < 0) return "unknown";
  const ext = lower.slice(dotIdx + 1);
  switch (ext) {
    case "psd":
    case "psb":
      return "photoshop";
    case "ai":
    case "eps":
      return "illustrator";
    case "indd":
    case "idml":
      return "indesign";
    case "cdr":
      return "coreldraw";
    case "pptx":
    case "potx":
    case "ppsx":
      return "powerpoint";
    case "docx":
    case "dotx":
      return "word";
    case "sketch":
      return "sketch";
    case "xd":
      return "xd";
    case "pdf":
      return "pdf";
    case "svg":
      return "svg";
    case "html":
    case "htm":
    case "css":
      return "web";
    default:
      return "unknown";
  }
}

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
  sortMode: FontSortMode;
  onSortModeChange: (s: FontSortMode) => void;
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
  filtersOpen: boolean;
  activeFilterCount: number;
  onToggleFilters: () => void;
  onExpandAllFamilies?: () => void;
  onCollapseAllFamilies?: () => void;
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
  filtersOpen,
  activeFilterCount,
  onToggleFilters,
  onExpandAllFamilies,
  onCollapseAllFamilies,
  miniMode,
  scrollHidden = false,
}) => {
  const { t } = useI18n();
  const [targetMenuOpen, setTargetMenuOpen] = useState(false);
  const [presetMenuOpen, setPresetMenuOpen] = useState(false);
  const [optionsMenuOpen, setOptionsMenuOpen] = useState(false);
  // Never hide while one of its menus is open. (The list also won't ask it to hide
  // while focus is inside it: see `data-app-toolbar`.)
  const hidden = scrollHidden && !targetMenuOpen && !presetMenuOpen && !optionsMenuOpen;
  const targetMenuRef = useRef<HTMLDivElement>(null);
  const presetMenuRef = useRef<HTMLDivElement>(null);
  const optionsMenuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!targetMenuOpen && !presetMenuOpen && !optionsMenuOpen) return;
    const onDown = (e: MouseEvent) => {
      const target = e.target as Node;
      if (targetMenuOpen && targetMenuRef.current && !targetMenuRef.current.contains(target)) {
        setTargetMenuOpen(false);
      }
      if (presetMenuOpen && presetMenuRef.current && !presetMenuRef.current.contains(target)) {
        setPresetMenuOpen(false);
      }
      if (optionsMenuOpen && optionsMenuRef.current && !optionsMenuRef.current.contains(target)) {
        setOptionsMenuOpen(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setTargetMenuOpen(false);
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
  }, [targetMenuOpen, presetMenuOpen, optionsMenuOpen]);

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
        : t("toolbar.targetShortUnknown")
      : targetOptions.find((o) => o.value === targetMode)?.name || targetMode;
  const targetTriggerLabel =
    targetMode === "auto" ? activeTargetLabel : `${lockPrefix}: ${activeTargetLabel}`;

  const sortOptions: Array<{
    value: FontSortMode;
    label: string;
  }> = [
    { value: "name", label: t("toolbar.sortName") },
    { value: "recent", label: t("toolbar.sortRecent") },
    { value: "popular", label: t("toolbar.sortPopular") },
    { value: "size", label: t("toolbar.sortSize") },
    { value: "weight", label: t("toolbar.sortWeight") },
    { value: "width_narrow", label: t("toolbar.sortWidthNarrow") },
    { value: "width_wide", label: t("toolbar.sortWidthWide") },
  ];

  const effectiveAppKind =
    targetMode === "auto" ? targetApp.appKind : targetMode;

  const isTargetReady =
    targetMode !== "auto" || (targetApp.appKind !== "unknown" && !!targetApp.processName);

  return (
    <div
      data-app-toolbar
      aria-hidden={hidden}
      className={cn(
        // 0fr→1fr animates the height. When hiding, visibility flips after the fade so
        // the hidden controls can't be focused; when showing it flips at once, so focus
        // (Ctrl+K) can land on the first frame.
        "grid shrink-0 bg-transparent duration-200 ease-out",
        hidden
          ? "invisible grid-rows-[0fr] opacity-0 [transition-property:grid-template-rows,opacity,visibility]"
          : "visible grid-rows-[1fr] opacity-100 [transition-property:grid-template-rows,opacity]"
      )}
    >
      <div className={cn("min-h-0", hidden && "overflow-hidden")}>
        <div className="px-4 pt-3 pb-2">
          {/* Row 1: Search + Essential Actions */}
          <div className="flex items-center gap-1.5">
            <div className="relative min-w-[120px] flex-1">
              <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" />
              <input
                ref={searchInputRef}
                value={searchQuery}
                onChange={(e) => onSearchChange(e.target.value)}
                placeholder={t("toolbar.searchPlaceholder")}
                className="h-8 w-full rounded-lg bg-muted/70 pl-8 pr-[68px] text-[12.5px] text-foreground placeholder:text-muted-foreground/65 transition-colors focus:bg-card focus:ring-2 focus:ring-primary/25 focus:outline-none"
              />
              {searchQuery ? (
                <button
                  type="button"
                  onClick={() => onSearchChange("")}
                  className="absolute right-2 top-1/2 -translate-y-1/2 rounded-md p-0.5 text-muted-foreground hover:bg-accent hover:text-foreground"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              ) : (
                <kbd className="pointer-events-none absolute right-2 top-1/2 -translate-y-1/2 rounded bg-background/70 px-1.5 py-0.5 font-mono text-[12px] text-muted-foreground/80">
                  Ctrl K
                </kbd>
              )}
            </div>

            {/* Target App Switcher + Click-to-apply + Filters + Inspector */}
            <div className="flex items-center gap-1.5 shrink-0">
              <div ref={targetMenuRef} className="relative">
                <button
                  type="button"
                  data-target-dropdown-trigger
                  onClick={() => setTargetMenuOpen((v) => !v)}
                  aria-label={targetTriggerLabel}
                  title={`${targetTriggerLabel}\n${
                    targetApp.windowTitle
                      ? t("toolbar.targetTooltipWindow", { title: targetApp.windowTitle })
                      : t("toolbar.targetTooltipDefault")
                  }`}
                  className={cn(
                    "flex h-8 w-8 shrink-0 items-center justify-center rounded-lg transition-colors hover:bg-accent",
                    targetMenuOpen ? "bg-accent" : "bg-muted/70",
                    isTargetReady
                      ? "text-foreground"
                      : "text-muted-foreground hover:text-foreground"
                  )}
                >
                  <div className="relative flex items-center shrink-0">
                    <TargetAppIcon kind={effectiveAppKind} />
                    {isTargetReady && (
                      <span className="absolute -right-0.5 -top-0.5 h-2 w-2 rounded-full bg-emerald-500 ring-2 ring-background" />
                    )}
                  </div>
                </button>

                {targetMenuOpen && (
                  <div
                    data-target-dropdown-menu
                    className="absolute right-0 top-[calc(100%+6px)] z-50 w-[272px] max-h-80 overflow-y-auto rounded-xl bg-popover/95 p-1.5 shadow-popover-soft backdrop-blur-md"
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
                            <div className="mt-2 px-2 py-0.5 text-[12px] font-medium uppercase tracking-wider text-muted-foreground/75">
                              {groupLabel}
                            </div>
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
                                  <div className="truncate text-[12px] text-emerald-500">
                                    {targetApp.displayLabel}
                                  </div>
                                )}
                              </div>
                            </div>
                            <div className="flex items-center gap-1.5 shrink-0">
                              {opt.mode && (
                                <span
                                  className={cn(
                                    "rounded px-1 py-px text-[12px]",
                                    opt.mode === "direct"
                                      ? "bg-emerald-500/15 text-emerald-500"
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
                aria-label={t("toolbar.clickToApply")}
                className={cn(
                  "flex h-8 w-8 shrink-0 items-center justify-center rounded-lg transition-colors",
                  clickToApply
                    ? "bg-primary/15 text-primary"
                    : "bg-muted/70 text-muted-foreground hover:bg-accent hover:text-foreground"
                )}
              >
                <MousePointerClick className="h-3.5 w-3.5" />
              </button>

              {!miniMode && (
                <>
                  <button
                    type="button"
                    onClick={onToggleFilters}
                    title={t("toolbar.filters")}
                    aria-label={t("toolbar.filters")}
                    className={cn(
                      "relative flex h-8 w-8 shrink-0 items-center justify-center rounded-lg transition-colors",
                      filtersOpen || activeFilterCount > 0
                        ? "bg-primary/15 text-primary"
                        : "bg-muted/70 text-muted-foreground hover:bg-accent hover:text-foreground"
                    )}
                  >
                    <Filter className="h-3.5 w-3.5 shrink-0" />
                    {activeFilterCount > 0 && (
                      <span className="absolute -right-1 -top-1 inline-flex h-4 min-w-[16px] items-center justify-center rounded-full bg-primary px-1 font-mono text-[10.5px] leading-none text-primary-foreground tabular-nums ring-2 ring-surface">
                        {activeFilterCount}
                      </span>
                    )}
                  </button>

                  <button
                    type="button"
                    onClick={onToggleRightPanel}
                    title={
                      rightPanelOpen
                        ? `${t("inspector.collapse")} (Ctrl+\\)`
                        : `${t("inspector.expand")} (Ctrl+\\)`
                    }
                    aria-label={t("toolbar.toggleRightPanel")}
                    className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-muted/70 text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
                  >
                    {rightPanelOpen ? (
                      <PanelRightClose className="h-3.5 w-3.5" />
                    ) : (
                      <PanelRightOpen className="h-3.5 w-3.5" />
                    )}
                  </button>
                </>
              )}
            </div>
          </div>

          {/* Row 2: Essential Specimen Preview, Font Size, View Switch & Display Options */}
          {!miniMode && (
            <div className="flex items-center gap-1.5 pt-2">
              {/* Preview input with clickable specimen preset popover */}
              <div ref={presetMenuRef} className="relative min-w-[96px] flex-1">
                <button
                  type="button"
                  onClick={() => setPresetMenuOpen((v) => !v)}
                  title={t("toolbar.presetsTooltip")}
                  className={cn(
                    "absolute left-1 top-1/2 -translate-y-1/2 flex h-5 w-5 items-center justify-center rounded-md transition-colors",
                    presetMenuOpen
                      ? "bg-primary/15 text-primary"
                      : "text-muted-foreground/75 hover:bg-accent hover:text-foreground"
                  )}
                >
                  <Sparkles className="h-3 w-3" />
                </button>
                <input
                  value={previewText}
                  onChange={(e) => onPreviewTextChange(e.target.value)}
                  placeholder={t("toolbar.previewPlaceholder")}
                  className="h-7 w-full rounded-lg bg-muted/70 pl-7 pr-6 text-xs text-foreground placeholder:text-muted-foreground/60 transition-colors focus:bg-card focus:ring-2 focus:ring-primary/25 focus:outline-none"
                />
                {previewText && (
                  <button
                    type="button"
                    onClick={() => onPreviewTextChange("")}
                    className="absolute right-1.5 top-1/2 -translate-y-1/2 rounded p-0.5 text-muted-foreground/70 hover:bg-accent hover:text-foreground"
                  >
                    <X className="h-3 w-3" />
                  </button>
                )}

                {presetMenuOpen && (
                  <div className="absolute left-0 top-[calc(100%+6px)] z-50 w-56 rounded-xl bg-popover/95 p-1.5 shadow-popover-soft backdrop-blur-md space-y-0.5">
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
                            "flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-left text-xs transition-colors",
                            isPresetActive
                              ? "bg-primary/15 text-primary font-medium"
                              : "text-popover-foreground hover:bg-accent"
                          )}
                        >
                          <span className="truncate">{p.label}</span>
                          {isPresetActive && <Check className="h-3.5 w-3.5 shrink-0" />}
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>

              <div className="flex items-center gap-1.5 shrink-0">
                {/* List / Grid / Paged Switch */}
                <div className="flex shrink-0 items-center gap-0.5 rounded-lg bg-muted/70 p-0.5">
                  <button
                    type="button"
                    onClick={() => onViewModeChange("list")}
                    title={t("toolbar.viewList")}
                    className={cn(
                      "rounded-md p-1 transition-colors",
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
                      "rounded-md p-1 transition-colors",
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
                      "rounded-md p-1 transition-colors",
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
                      "rounded-md p-1 transition-colors",
                      viewMode === "glyph"
                        ? "bg-card text-foreground shadow-card-rest"
                        : "text-muted-foreground hover:text-foreground"
                    )}
                  >
                    <Grid3x3 className="h-3.5 w-3.5" />
                  </button>
                </div>

                {/* Hover magnifier: standalone toggle, zoom level cycles when on */}
                <div
                  className={cn(
                    "flex h-7 shrink-0 items-center rounded-lg transition-colors",
                    magnifierMode ? "bg-primary/15 text-primary" : "bg-muted/70 text-muted-foreground"
                  )}
                >
                  <button
                    type="button"
                    data-loupe-toggle
                    onClick={onToggleMagnifier}
                    title={t("loupe.toggleTooltip")}
                    aria-label={t("loupe.btn")}
                    aria-pressed={magnifierMode}
                    className={cn(
                      "flex h-7 w-7 items-center justify-center rounded-lg transition-colors",
                      !magnifierMode && "hover:bg-accent hover:text-foreground"
                    )}
                  >
                    <ZoomIn className="h-3.5 w-3.5" />
                  </button>
                  {magnifierMode && (
                    <button
                      type="button"
                      onClick={() => onChangeMagnifierZoom(magnifierZoom >= 4 ? 2 : magnifierZoom + 1)}
                      title={t("loupe.zoomCycle")}
                      className="-ml-1 h-7 rounded-r-lg pl-0.5 pr-2 font-mono text-[12px] font-medium tabular-nums hover:bg-primary/10"
                    >
                      {magnifierZoom}x
                    </button>
                  )}
                </div>

                {/* Conditional Active Status Chips (only shown when turned on) */}
                {compareCount > 0 && (
                  <button
                    type="button"
                    onClick={onOpenCompare}
                    className="flex h-7 shrink-0 items-center gap-1 rounded-lg bg-primary/15 px-2 text-[12px] font-medium text-primary whitespace-nowrap hover:bg-primary/25 transition-colors"
                  >
                    <Columns2 className="h-3 w-3 shrink-0" />
                    <span>{t("toolbar.compareShort", { count: compareCount })}</span>
                  </button>
                )}

                {/* Display & Sort Options Popover */}
                <div ref={optionsMenuRef} className="relative shrink-0">
                  <button
                    type="button"
                    onClick={() => setOptionsMenuOpen((v) => !v)}
                    title={t("toolbar.viewOptionsTooltip")}
                    aria-label={t("toolbar.viewOptions")}
                    className={cn(
                      "flex h-7 shrink-0 items-center gap-1 rounded-lg px-2 text-[12px] font-medium whitespace-nowrap transition-colors",
                      optionsMenuOpen || sortMode !== "name"
                        ? "bg-primary/15 text-primary"
                        : "bg-muted/70 text-muted-foreground hover:bg-accent hover:text-foreground"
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

                  {optionsMenuOpen && (
                    <div className="absolute right-0 top-[calc(100%+6px)] z-50 w-64 rounded-xl bg-popover/95 p-3 shadow-popover-soft backdrop-blur-md space-y-3">
                      {/* Preview font size */}
                      <div className="space-y-2">
                        <div className="flex items-center justify-between">
                          <span className="text-[12px] font-medium uppercase tracking-wider text-muted-foreground">
                            {t("toolbar.fontSize")}
                          </span>
                          <span className="font-mono text-[12px] tabular-nums text-foreground">
                            {previewSize}px
                          </span>
                        </div>
                        <input
                          type="range"
                          min={18}
                          max={64}
                          value={previewSize}
                          onChange={(e) => onPreviewSizeChange(Number(e.target.value))}
                          className="h-1 w-full cursor-pointer accent-[hsl(var(--primary))]"
                        />
                        <div className="grid grid-cols-4 gap-1">
                          {[24, 32, 48, 64].map((sz) => (
                            <button
                              key={sz}
                              type="button"
                              onClick={() => onPreviewSizeChange(sz)}
                              className={cn(
                                "rounded-md py-1 font-mono text-[12px] tabular-nums transition-colors",
                                previewSize === sz
                                  ? "bg-primary/15 text-primary font-medium"
                                  : "bg-muted/55 text-muted-foreground hover:bg-accent hover:text-foreground"
                              )}
                            >
                              {sz}
                            </button>
                          ))}
                        </div>
                      </div>

                      {/* Sort Mode */}
                      <div className="space-y-1.5">
                        <div className="text-[12px] font-medium uppercase tracking-wider text-muted-foreground">
                          {t("toolbar.sortTitle")}
                        </div>
                        <div className="flex flex-wrap gap-1">
                          {sortOptions.map((opt) => {
                            const active = sortMode === opt.value;
                            return (
                              <button
                                key={opt.value}
                                type="button"
                                onClick={() => onSortModeChange(opt.value)}
                                className={cn(
                                  "rounded-md px-2 py-1 text-[12px] whitespace-nowrap transition-colors",
                                  active
                                    ? "bg-primary/15 text-primary font-medium"
                                    : "bg-muted/60 text-muted-foreground hover:bg-accent hover:text-foreground"
                                )}
                              >
                                {opt.label}
                              </button>
                            );
                          })}
                        </div>
                      </div>

                      {/* Display & Tools */}
                      <div className="space-y-1.5">
                        <div className="text-[12px] font-medium uppercase tracking-wider text-muted-foreground">
                          {t("toolbar.displayTitle")}
                        </div>

                        {/* Group by Family */}
                        <div className="space-y-1.5">
                          <button
                            type="button"
                            onClick={onToggleGroupByFamily}
                            className={cn(
                              "flex w-full items-center justify-between rounded-lg px-2.5 py-1.5 text-xs transition-colors",
                              groupByFamily
                                ? "bg-primary/15 text-primary font-medium"
                                : "bg-muted/50 text-popover-foreground hover:bg-accent"
                            )}
                          >
                            <span className="flex items-center gap-2">
                              <Layers className="h-3.5 w-3.5" />
                              <span>{t("toolbar.groupFamily")}</span>
                            </span>
                            {groupByFamily && <Check className="h-3.5 w-3.5" />}
                          </button>

                          {groupByFamily && (onExpandAllFamilies || onCollapseAllFamilies) && (
                            <div className="grid grid-cols-2 gap-1 pl-1">
                              {onExpandAllFamilies && (
                                <button
                                  type="button"
                                  onClick={() => {
                                    onExpandAllFamilies();
                                    setOptionsMenuOpen(false);
                                  }}
                                  className="rounded-md bg-muted/55 px-2 py-1 text-[12px] text-muted-foreground hover:bg-accent hover:text-foreground transition-colors"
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
                                  className="rounded-md bg-muted/55 px-2 py-1 text-[12px] text-muted-foreground hover:bg-accent hover:text-foreground transition-colors"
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
                          className="flex w-full items-center justify-between rounded-lg bg-muted/50 px-2.5 py-1.5 text-xs text-popover-foreground hover:bg-accent transition-colors"
                        >
                          <span className="flex items-center gap-2">
                            <Columns2 className="h-3.5 w-3.5" />
                            <span>
                              {compareCount > 0
                                ? t("toolbar.compareBtn", { count: compareCount })
                                : t("toolbar.compareEmpty")}
                            </span>
                          </span>
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
