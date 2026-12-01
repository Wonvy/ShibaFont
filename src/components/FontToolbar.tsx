import React from "react";
import {
  Layers,
  LayoutGrid,
  List,
  MousePointerClick,
  PanelRightClose,
  PanelRightOpen,
  Search,
  Sparkles,
  X,
  ZoomIn,
} from "lucide-react";
import type { TargetAppInfo } from "../types";
import { useI18n } from "../lib/i18n";
import { cn } from "../lib/utils";

interface FontToolbarProps {
  searchQuery: string;
  onSearchChange: (q: string) => void;
  searchInputRef: React.RefObject<HTMLInputElement>;
  previewText: string;
  onPreviewTextChange: (t: string) => void;
  previewSize: number;
  onPreviewSizeChange: (s: number) => void;
  viewMode: "list" | "grid";
  onViewModeChange: (m: "list" | "grid") => void;
  sortMode: "name" | "recent" | "weight";
  onSortModeChange: (s: "name" | "recent" | "weight") => void;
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
  miniMode,
}) => {
  const { t } = useI18n();

  const lockPrefix = t("toolbar.targetLockPrefix");
  const targetOptions = [
    { value: "auto", label: t("toolbar.targetAuto") },
    { value: "powerpoint", label: `${lockPrefix}: PowerPoint` },
    { value: "wps", label: `${lockPrefix}: WPS` },
    { value: "photoshop", label: `${lockPrefix}: Photoshop` },
    { value: "illustrator", label: `${lockPrefix}: Illustrator` },
    { value: "figma", label: `${lockPrefix}: Figma` },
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
      : targetOptions
          .find((o) => o.value === targetMode)
          ?.label.replace(`${lockPrefix}: `, "") || targetMode;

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
          <div
            className={cn(
              "flex h-8 items-center gap-1.5 rounded-md border px-2 text-xs",
              isTargetReady
                ? "border-emerald-500/35 bg-emerald-500/10 text-foreground"
                : "border-border bg-card text-muted-foreground"
            )}
            title={
              targetApp.windowTitle
                ? t("toolbar.targetTooltipWindow", { title: targetApp.windowTitle })
                : t("toolbar.targetTooltipDefault")
            }
          >
            <span
              className={cn(
                "h-2 w-2 shrink-0 rounded-full",
                isTargetReady ? "bg-emerald-500 animate-pulse" : "bg-zinc-500"
              )}
            />
            <select
              value={targetMode}
              onChange={(e) => onTargetModeChange(e.target.value)}
              className="bg-transparent text-xs font-medium text-foreground focus:outline-none cursor-pointer"
            >
              {targetOptions.map((opt) => (
                <option
                  key={opt.value}
                  value={opt.value}
                  className="bg-popover text-popover-foreground"
                >
                  {opt.value === "auto"
                    ? `${t("toolbar.targetPrefix")}: ${activeTargetLabel}`
                    : opt.label}
                </option>
              ))}
            </select>
          </div>

          <button
            type="button"
            onClick={onToggleClickToApply}
            title={t("toolbar.clickToApplyTooltip")}
            className={cn(
              "flex h-8 items-center gap-1 rounded-md border px-2.5 text-xs font-medium transition-colors",
              clickToApply
                ? "border-primary/45 bg-primary/15 text-primary"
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
                onSortModeChange(e.target.value as "name" | "recent" | "weight")
              }
              className="h-7 rounded-md border border-border bg-card px-2 text-xs text-foreground focus:outline-none"
            >
              <option value="name" className="bg-popover text-popover-foreground">
                {t("toolbar.sortName")}
              </option>
              <option value="recent" className="bg-popover text-popover-foreground">
                {t("toolbar.sortRecent")}
              </option>
              <option value="weight" className="bg-popover text-popover-foreground">
                {t("toolbar.sortWeight")}
              </option>
            </select>

            {/* List / Grid Switch */}
            <div className="flex items-center rounded-md border border-border bg-card p-0.5">
              <button
                type="button"
                onClick={() => onViewModeChange("list")}
                title={t("toolbar.viewList")}
                className={cn(
                  "rounded p-1 transition-colors",
                  viewMode === "list"
                    ? "bg-primary text-primary-foreground"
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
                    ? "bg-primary text-primary-foreground"
                    : "text-muted-foreground hover:text-foreground"
                )}
              >
                <LayoutGrid className="h-3.5 w-3.5" />
              </button>
            </div>

            {/* Magnifier Toggle */}
            <div className="flex items-center rounded-md border border-border bg-card p-0.5">
              <button
                type="button"
                onClick={onToggleMagnifier}
                title={t("loupe.toggleTooltip")}
                className={cn(
                  "flex items-center gap-1 rounded px-1.5 py-1 text-[11px] transition-colors",
                  magnifierMode
                    ? "bg-primary text-primary-foreground font-medium"
                    : "text-muted-foreground hover:text-foreground"
                )}
              >
                <ZoomIn className="h-3.5 w-3.5" />
                <span className="hidden lg:inline">{t("loupe.btn")}</span>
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
                  ? "border-primary/45 bg-primary/15 text-primary font-medium"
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
                "flex h-7 w-7 items-center justify-center rounded-md border border-border transition-colors",
                rightPanelOpen
                  ? "bg-primary/15 border-primary/40 text-primary"
                  : "bg-card text-muted-foreground hover:text-foreground"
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
