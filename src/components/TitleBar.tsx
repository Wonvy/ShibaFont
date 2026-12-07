import React, { useEffect, useRef, useState } from "react";
import {
  BookOpen,
  ChevronDown,
  Cloud,
  Copy,
  Minus,
  Moon,
  MoreHorizontal,
  MousePointerClick,
  Pin,
  PinOff,
  RefreshCw,
  ScanSearch,
  Search,
  Settings,
  Square,
  Sun,
  X,
} from "lucide-react";
import type { TargetAppInfo, ThemeMode } from "../types";
import { isTauriRuntime, windowControls } from "../lib/tauri";
import { useI18n } from "../lib/i18n";
import { cn } from "../lib/utils";
import {
  TargetAppIcon,
  TargetAppOptionsList,
  TargetAppSelector,
  getTargetAppOptions,
} from "./TargetAppControl";
import { Button } from "./ui/button";

interface TitleBarProps {
  theme: ThemeMode;
  onCycleTheme: () => void;
  miniMode: boolean;
  onToggleMiniMode: () => void;
  isMaximized: boolean;
  scanning: boolean;
  syncing: boolean;
  showCloudSync?: boolean;
  onRescan: () => void;
  onSyncCloud: () => void;
  onOpenSettings: () => void;
  targetApp: TargetAppInfo;
  targetMode: string;
  onTargetModeChange: (mode: string) => void;
  clickToApply: boolean;
  onToggleClickToApply: () => void;
  showSearch?: boolean;
  searchQuery?: string;
  onSearchChange?: (q: string) => void;
  searchInputRef?: React.RefObject<HTMLInputElement>;
  onOpenImageMatch?: () => void;
  sidebarWidth?: number;
  sidebarCollapsed?: boolean;
}

export const TitleBar: React.FC<TitleBarProps> = ({
  theme,
  onCycleTheme,
  miniMode,
  onToggleMiniMode,
  isMaximized,
  scanning,
  syncing,
  showCloudSync = false,
  onRescan,
  onSyncCloud,
  onOpenSettings,
  targetApp,
  targetMode,
  onTargetModeChange,
  clickToApply,
  onToggleClickToApply,
  showSearch = false,
  searchQuery = "",
  onSearchChange,
  searchInputRef,
  onOpenImageMatch,
  sidebarWidth,
  sidebarCollapsed = false,
}) => {
  const { t } = useI18n();
  const isTauri = isTauriRuntime();
  const headerRef = useRef<HTMLElement>(null);
  const overflowRef = useRef<HTMLDivElement>(null);
  const [headerWidth, setHeaderWidth] = useState(0);
  const [overflowOpen, setOverflowOpen] = useState(false);
  const [overflowTargetExpanded, setOverflowTargetExpanded] = useState(false);

  useEffect(() => {
    const el = headerRef.current;
    if (!el) return;
    const sync = () => setHeaderWidth(Math.round(el.getBoundingClientRect().width));
    sync();
    if (typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(sync);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const alignWithMain = !miniMode && showSearch && typeof sidebarWidth === "number" && sidebarWidth > 0;
  const showBrandSubtitle = !miniMode && !sidebarCollapsed && (!alignWithMain || sidebarWidth >= 176);

  const tauriControlsReserve = isTauri ? 104 : 0;
  const leftReserve = alignWithMain ? sidebarWidth : 120;
  const collapseActions =
    !miniMode &&
    showSearch &&
    headerWidth > 0 &&
    headerWidth - leftReserve - tauriControlsReserve < 520;

  useEffect(() => {
    if (!collapseActions) {
      setOverflowOpen(false);
      setOverflowTargetExpanded(false);
    }
  }, [collapseActions]);

  useEffect(() => {
    if (!overflowOpen) return;
    const onDown = (e: MouseEvent) => {
      if (overflowRef.current && !overflowRef.current.contains(e.target as Node)) {
        setOverflowOpen(false);
        setOverflowTargetExpanded(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setOverflowOpen(false);
        setOverflowTargetExpanded(false);
      }
    };
    window.addEventListener("mousedown", onDown);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("mousedown", onDown);
      window.removeEventListener("keydown", onKey);
    };
  }, [overflowOpen]);

  const targetOptions = getTargetAppOptions(t);
  const effectiveAppKind = targetMode === "auto" ? targetApp.appKind : targetMode;
  const isTargetReady =
    targetMode !== "auto" || (targetApp.appKind !== "unknown" && !!targetApp.processName);
  const activeTargetLabel =
    targetMode === "auto"
      ? targetApp.appKind !== "unknown"
        ? targetApp.displayLabel
        : t("toolbar.targetShortUnknown")
      : targetOptions.find((o) => o.value === targetMode)?.name || targetMode;
  const themeLabel =
    theme === "dark"
      ? t("title.themeDark")
      : theme === "light"
        ? t("title.themeLight")
        : t("title.themePaper");

  return (
    <header
      ref={headerRef}
      data-tauri-drag-region={isTauri && !miniMode ? "" : undefined}
      onMouseDown={(e) => {
        if (!isTauri || !miniMode || e.button !== 0) return;
        const target = e.target as HTMLElement;
        if (target.closest("button, input, select, [data-no-drag]")) return;
        e.preventDefault();
        if (e.detail === 2) return;
        windowControls.startDragging().catch(() => {});
      }}
      className={cn(
        "relative z-30 flex h-11 shrink-0 items-center justify-between bg-surface select-none",
        alignWithMain ? "pr-3" : "gap-2 px-3"
      )}
    >
      {/* Left: Brand Mark (width matches Sidebar so Search aligns flush with middle column) */}
      <div
        style={alignWithMain ? { width: sidebarWidth } : undefined}
        className={cn(
          "pointer-events-none flex shrink-0 items-center min-w-0 overflow-hidden",
          alignWithMain
            ? sidebarCollapsed
              ? "justify-center"
              : "gap-2 px-3"
            : "gap-2"
        )}
      >
        <img
          src="/favicon.png"
          alt="ShibaFont"
          draggable={false}
          className="h-6 w-6 shrink-0 object-contain drop-shadow-sm"
        />
        {!sidebarCollapsed && (
          <div className="flex items-baseline gap-1.5 min-w-0">
            <span className="text-[13px] font-semibold tracking-[-0.015em] text-foreground truncate">
              ShibaFont
            </span>
            {showBrandSubtitle && (
              <span className="hidden md:inline text-[12px] text-muted-foreground truncate">
                {t("app.subtitle")}
              </span>
            )}
          </div>
        )}
      </div>

      {/* Center-Left: Global Font Search aligned to the left edge of the middle pane */}
      {showSearch && onSearchChange && (
        <div
          data-tauri-drag-region={isTauri && !miniMode ? "" : undefined}
          className={cn(
            "flex min-w-0 flex-1 items-center justify-start",
            alignWithMain ? "pl-4 pr-2" : "px-1"
          )}
        >
          <div
            data-no-drag
            className="relative w-full max-w-[440px] min-w-[140px]"
          >
            <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" />
            <input
              ref={searchInputRef}
              value={searchQuery}
              onChange={(e) => onSearchChange(e.target.value)}
              onDoubleClick={(e) => {
                e.stopPropagation();
                if (searchQuery) onSearchChange("");
              }}
              placeholder={t("toolbar.searchPlaceholder")}
              className={cn(
                "peer h-7 w-full rounded-lg border border-border/55 bg-background/75 pl-8 text-[12px] text-foreground placeholder:text-muted-foreground/65 transition-colors focus:border-primary/45 focus:bg-card focus:ring-2 focus:ring-primary/20 focus:outline-none",
                onOpenImageMatch ? "pr-8 md:pr-[88px]" : "pr-7 md:pr-[60px]"
              )}
            />
            <div className="absolute right-1 top-1/2 flex -translate-y-1/2 items-center gap-1">
              {searchQuery ? (
                <button
                  type="button"
                  onClick={() => onSearchChange("")}
                  className="rounded-md p-0.5 text-muted-foreground hover:bg-accent hover:text-foreground"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              ) : (
                <kbd className="pointer-events-none hidden md:inline-block rounded bg-muted/80 px-1.5 py-0.5 font-mono text-[10.5px] text-muted-foreground/80 transition-opacity peer-focus:opacity-0">
                  Ctrl K
                </kbd>
              )}
              {onOpenImageMatch && (
                <>
                  <span
                    className={cn(
                      "h-3.5 w-px bg-border/75",
                      !searchQuery && "hidden md:inline-block"
                    )}
                  />
                  <button
                    type="button"
                    onClick={onOpenImageMatch}
                    title={t("toolbar.imageMatchTooltip")}
                    aria-label={t("toolbar.imageMatch")}
                    className="flex h-5 w-5 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
                  >
                    <ScanSearch className="h-3.5 w-3.5" />
                  </button>
                </>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Right: Action Groups + Window Controls */}
      <div className="flex items-center gap-1 shrink-0" data-no-drag>
        {collapseActions ? (
          <div ref={overflowRef} className="relative">
            <button
              type="button"
              onClick={() =>
                setOverflowOpen((v) => {
                  const next = !v;
                  if (!next) setOverflowTargetExpanded(false);
                  return next;
                })
              }
              title={t("title.moreActions")}
              aria-label={t("title.moreActions")}
              aria-expanded={overflowOpen}
              className={cn(
                "relative flex h-7 w-7 items-center justify-center rounded-lg bg-muted/55 text-muted-foreground transition-colors hover:bg-accent hover:text-foreground",
                overflowOpen && "bg-accent text-foreground"
              )}
            >
              {scanning || syncing ? (
                <RefreshCw className="h-3.5 w-3.5 animate-spin text-primary" />
              ) : (
                <MoreHorizontal className="h-4 w-4" />
              )}
              {isTargetReady && !scanning && !syncing && (
                <span className="absolute right-1 top-1 h-1.5 w-1.5 rounded-full bg-emerald-500 ring-1 ring-surface" />
              )}
            </button>

            {overflowOpen && (
              <div className="absolute right-0 top-[calc(100%+6px)] z-50 w-64 max-w-[calc(100vw-16px)] rounded-xl border border-border/65 bg-popover/95 p-1.5 shadow-popover-soft backdrop-blur-md space-y-0.5">
                {/* Target App Row + Expandable Inline Picker */}
                <div>
                  <button
                    type="button"
                    data-target-dropdown-trigger
                    onClick={() => setOverflowTargetExpanded((v) => !v)}
                    className="flex w-full items-center justify-between gap-2 rounded-lg px-2 py-1.5 text-left text-xs text-popover-foreground transition-colors hover:bg-accent"
                  >
                    <span className="flex items-center gap-2 min-w-0">
                      <span className="relative flex shrink-0 items-center">
                        <TargetAppIcon kind={effectiveAppKind} />
                        {isTargetReady && (
                          <span className="absolute -right-0.5 -top-0.5 h-2 w-2 rounded-full bg-emerald-500 ring-2 ring-popover" />
                        )}
                      </span>
                      <span className="truncate font-medium">{activeTargetLabel}</span>
                    </span>
                    <ChevronDown
                      className={cn(
                        "h-3.5 w-3.5 shrink-0 text-muted-foreground transition-transform duration-150",
                        overflowTargetExpanded && "rotate-180 text-foreground"
                      )}
                    />
                  </button>

                  {overflowTargetExpanded && (
                    <div
                      data-target-dropdown-menu
                      className="mt-1 max-h-52 overflow-y-auto rounded-lg border border-border/60 bg-background/65 p-1"
                    >
                      <TargetAppOptionsList
                        targetApp={targetApp}
                        targetMode={targetMode}
                        onSelect={(mode) => {
                          onTargetModeChange(mode);
                          setOverflowTargetExpanded(false);
                        }}
                      />
                    </div>
                  )}
                </div>

                {/* Click-to-Apply Toggle */}
                <button
                  type="button"
                  onClick={onToggleClickToApply}
                  aria-label={t("toolbar.clickToApply")}
                  aria-pressed={clickToApply}
                  className="flex w-full items-center justify-between gap-2 rounded-lg px-2 py-1.5 text-left text-xs text-popover-foreground transition-colors hover:bg-accent"
                >
                  <span className="flex items-center gap-2 min-w-0">
                    <MousePointerClick
                      className={cn(
                        "h-3.5 w-3.5 shrink-0",
                        clickToApply ? "text-primary" : "text-muted-foreground"
                      )}
                    />
                    <span className="truncate">{t("toolbar.clickToApply")}</span>
                  </span>
                  <span
                    className={cn(
                      "inline-flex h-4 w-7 shrink-0 items-center rounded-full transition-colors",
                      clickToApply ? "bg-primary" : "bg-muted-foreground/25"
                    )}
                  >
                    <span
                      className={cn(
                        "h-3 w-3 rounded-full bg-white shadow-sm transition-transform",
                        clickToApply ? "translate-x-[14px]" : "translate-x-[2px]"
                      )}
                    />
                  </span>
                </button>

                {/* Rescan */}
                <button
                  type="button"
                  onClick={() => {
                    onRescan();
                    setOverflowOpen(false);
                  }}
                  disabled={scanning}
                  className="flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left text-xs text-popover-foreground transition-colors hover:bg-accent disabled:pointer-events-none disabled:opacity-50"
                >
                  <RefreshCw
                    className={cn(
                      "h-3.5 w-3.5 shrink-0 text-muted-foreground",
                      scanning && "animate-spin text-primary"
                    )}
                  />
                  <span>{scanning ? t("title.rescanning") : t("title.rescan")}</span>
                </button>

                {/* R2 Sync */}
                {showCloudSync && (
                  <button
                    type="button"
                    onClick={() => {
                      onSyncCloud();
                      setOverflowOpen(false);
                    }}
                    disabled={syncing}
                    className="flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left text-xs text-popover-foreground transition-colors hover:bg-accent disabled:pointer-events-none disabled:opacity-50"
                  >
                    <Cloud
                      className={cn(
                        "h-3.5 w-3.5 shrink-0 text-muted-foreground",
                        syncing && "animate-pulse text-primary"
                      )}
                    />
                    <span>{syncing ? t("title.syncing") : t("title.r2Sync")}</span>
                  </button>
                )}

                <div className="my-1 h-px bg-border/65" />

                {/* Pin / Mini Mode */}
                <button
                  type="button"
                  onClick={() => {
                    setOverflowOpen(false);
                    onToggleMiniMode();
                  }}
                  className="flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left text-xs text-popover-foreground transition-colors hover:bg-accent"
                >
                  <Pin className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
                  <span>{t("title.pinShort")}</span>
                </button>

                {/* Theme Cycle */}
                <button
                  type="button"
                  onClick={onCycleTheme}
                  className="flex w-full items-center justify-between gap-2 rounded-lg px-2 py-1.5 text-left text-xs text-popover-foreground transition-colors hover:bg-accent"
                >
                  <span className="flex items-center gap-2">
                    {theme === "dark" ? (
                      <Moon className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
                    ) : theme === "light" ? (
                      <Sun className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
                    ) : (
                      <BookOpen className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
                    )}
                    <span>{t("title.themeShort")}</span>
                  </span>
                  <span className="rounded bg-muted/70 px-1.5 py-0.5 text-[11px] text-muted-foreground">
                    {themeLabel}
                  </span>
                </button>
              </div>
            )}
          </div>
        ) : (
          <>
            {/* Grouped Library Refresh (Left) + Workflow Bridge Controls (Right) */}
            <div className="flex h-7 items-center gap-0.5 rounded-lg bg-muted/55 p-0.5">
              {!miniMode && (
                <>
                  <div className="group/scan relative flex items-center">
                    <button
                      type="button"
                      onClick={onRescan}
                      disabled={scanning}
                      aria-label={scanning ? t("title.rescanning") : t("title.rescan")}
                      title={t("title.rescanTooltip")}
                      className="flex h-6 w-6 shrink-0 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-accent hover:text-foreground disabled:pointer-events-none disabled:opacity-50"
                    >
                      <RefreshCw
                        className={cn("h-3.5 w-3.5", scanning && "animate-spin text-primary")}
                      />
                    </button>
                    <span className="pointer-events-none absolute left-1/2 top-[calc(100%+6px)] z-50 -translate-x-1/2 whitespace-nowrap rounded-md border border-border/70 bg-popover/95 px-2 py-0.5 text-[11px] font-medium text-popover-foreground opacity-0 shadow-popover-soft backdrop-blur-md transition-opacity duration-150 group-hover/scan:opacity-100">
                      {scanning ? t("title.rescanning") : t("title.rescan")}
                    </span>
                  </div>

                  {showCloudSync && (
                    <div className="group/sync relative flex items-center">
                      <button
                        type="button"
                        onClick={onSyncCloud}
                        disabled={syncing}
                        aria-label={syncing ? t("title.syncing") : t("title.r2Sync")}
                        title={t("title.r2SyncTooltip")}
                        className="flex h-6 w-6 shrink-0 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-accent hover:text-foreground disabled:pointer-events-none disabled:opacity-50"
                      >
                        <Cloud
                          className={cn("h-3.5 w-3.5", syncing && "animate-pulse text-primary")}
                        />
                      </button>
                      <span className="pointer-events-none absolute left-1/2 top-[calc(100%+6px)] z-50 -translate-x-1/2 whitespace-nowrap rounded-md border border-border/70 bg-popover/95 px-2 py-0.5 text-[11px] font-medium text-popover-foreground opacity-0 shadow-popover-soft backdrop-blur-md transition-opacity duration-150 group-hover/sync:opacity-100">
                        {syncing ? t("title.syncing") : t("title.r2Sync")}
                      </span>
                    </div>
                  )}

                  <span className="mx-0.5 h-3.5 w-px bg-border/70" />
                </>
              )}

              <TargetAppSelector
                targetApp={targetApp}
                targetMode={targetMode}
                onTargetModeChange={onTargetModeChange}
                miniMode={miniMode}
              />

              <button
                type="button"
                onClick={onToggleClickToApply}
                title={t("toolbar.clickToApplyTooltip")}
                aria-label={t("toolbar.clickToApply")}
                aria-pressed={clickToApply}
                className={cn(
                  "flex h-6 w-6 shrink-0 items-center justify-center rounded-md transition-colors",
                  clickToApply
                    ? "bg-primary/15 text-primary"
                    : "text-muted-foreground hover:bg-accent hover:text-foreground"
                )}
              >
                <MousePointerClick className="h-3.5 w-3.5" />
              </button>
            </div>

            <span className="mx-0.5 h-4 w-px bg-border/60" />

            <Button
              variant={miniMode ? "default" : "ghost"}
              size="icon"
              onClick={onToggleMiniMode}
              title={miniMode ? t("title.pinExit") : t("title.pinEnter")}
            >
              {miniMode ? <PinOff className="h-3.5 w-3.5" /> : <Pin className="h-3.5 w-3.5" />}
            </Button>

            {!miniMode && (
              <Button
                variant="ghost"
                size="icon"
                onClick={onCycleTheme}
                title={t("title.themeTooltip")}
              >
                {theme === "dark" ? (
                  <Moon className="h-3.5 w-3.5" />
                ) : theme === "light" ? (
                  <Sun className="h-3.5 w-3.5" />
                ) : (
                  <BookOpen className="h-3.5 w-3.5" />
                )}
              </Button>
            )}

            {miniMode && (
              <Button
                variant="ghost"
                size="icon"
                onClick={onOpenSettings}
                title={t("title.settingsTooltip")}
              >
                <Settings className="h-3.5 w-3.5" />
              </Button>
            )}
          </>
        )}

        {isTauri && (
          <div className="ml-1.5 flex items-center gap-1">
            <button
              type="button"
              onClick={() => windowControls.minimize()}
              title={t("title.minimize")}
              className="inline-flex h-7 w-7 items-center justify-center rounded-lg text-muted-foreground transition-colors hover:bg-accent/80 hover:text-foreground"
            >
              <Minus className="h-3.5 w-3.5" />
            </button>
            {!miniMode && (
              <button
                type="button"
                onClick={() => windowControls.toggleMaximize()}
                title={isMaximized ? t("title.restore") : t("title.maximize")}
                className="inline-flex h-7 w-7 items-center justify-center rounded-lg text-muted-foreground transition-colors hover:bg-accent/80 hover:text-foreground"
              >
                {isMaximized ? (
                  <Copy className="h-3 w-3" />
                ) : (
                  <Square className="h-3 w-3" />
                )}
              </button>
            )}
            <button
              type="button"
              onClick={() => windowControls.closeToTray()}
              title={t("title.hideToTray")}
              className="inline-flex h-7 w-7 items-center justify-center rounded-lg text-muted-foreground transition-colors hover:bg-destructive/15 hover:text-destructive"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        )}
      </div>
    </header>
  );
};
