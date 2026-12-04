import React from "react";
import {
  BookOpen,
  Cloud,
  Copy,
  Minus,
  Moon,
  Pin,
  PinOff,
  RefreshCw,
  Settings,
  Square,
  Sun,
  X,
} from "lucide-react";
import type { ThemeMode } from "../types";
import { isTauriRuntime, windowControls } from "../lib/tauri";
import { useI18n } from "../lib/i18n";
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
  dockedEdge?: "left" | "right" | "top" | null;
  onUndockEdge?: () => void;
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
  dockedEdge,
  onUndockEdge,
}) => {
  const { t } = useI18n();
  const isTauri = isTauriRuntime();

  return (
    <header
      onMouseDown={(e) => {
        if (!isTauri || e.button !== 0) return;
        const target = e.target as HTMLElement;
        if (target.closest("button, input, select, [data-no-drag]")) return;
        // startDragging() hands the mouse to the OS drag loop, so the WebView never
        // sees a `dblclick` afterwards. Detect the second click here instead.
        if (e.detail === 2) {
          if (!miniMode) windowControls.toggleMaximize().catch(() => {});
          return;
        }
        windowControls.startDragging().catch(() => {});
      }}
      className="flex h-11 shrink-0 items-center justify-between bg-surface px-3 select-none"
    >
      {/* Left: Brand Mark */}
      <div className="flex items-center gap-2 min-w-0">
        <img
          src="/favicon.png"
          alt="ShibaFont"
          className="h-6 w-6 shrink-0 object-contain drop-shadow-sm"
        />
        <div className="flex items-baseline gap-1.5 min-w-0">
          <span className="text-[13px] font-semibold tracking-[-0.015em] text-foreground truncate">
            ShibaFont
          </span>
          {!miniMode && (
            <span className="hidden md:inline text-[12px] text-muted-foreground">
              {t("app.subtitle")}
            </span>
          )}
        </div>
        {dockedEdge && onUndockEdge && (
          <button
            type="button"
            data-no-drag
            onClick={onUndockEdge}
            title={t("edgeDock.dockedTooltip")}
            className="inline-flex items-center gap-1 rounded-md bg-primary/15 px-1.5 py-0.5 text-[12px] font-medium text-primary hover:bg-primary/25 transition-colors"
          >
            <PinOff className="h-3 w-3" />
            <span>{t("edgeDock.dockedBadge")}</span>
          </button>
        )}
      </div>

      {/* Right: Action Groups + Window Controls */}
      <div className="flex items-center gap-1 shrink-0" data-no-drag>
        {!miniMode && (
          <>
            <Button
              variant="ghost"
              size="sm"
              onClick={onRescan}
              disabled={scanning}
              title={t("title.rescanTooltip")}
              className="gap-1 text-xs"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${scanning ? "animate-spin text-primary" : ""}`} />
              <span className="hidden sm:inline">
                {scanning ? t("title.rescanning") : t("title.rescan")}
              </span>
            </Button>

            {showCloudSync && (
              <Button
                variant="ghost"
                size="sm"
                onClick={onSyncCloud}
                disabled={syncing}
                title={t("title.r2SyncTooltip")}
                className="gap-1 text-xs"
              >
                <Cloud className={`h-3.5 w-3.5 ${syncing ? "animate-pulse text-primary" : ""}`} />
                <span className="hidden sm:inline">
                  {syncing ? t("title.syncing") : t("title.r2Sync")}
                </span>
              </Button>
            )}
          </>
        )}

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

        <Button
          variant="ghost"
          size="icon"
          onClick={onOpenSettings}
          title={t("title.settingsTooltip")}
        >
          <Settings className="h-3.5 w-3.5" />
        </Button>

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
