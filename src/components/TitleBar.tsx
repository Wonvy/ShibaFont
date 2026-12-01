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
  Wand2,
  Webhook,
  X,
} from "lucide-react";
import type { ApiServerInfo, ThemeMode } from "../types";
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
  onRescan: () => void;
  onSyncCloud: () => void;
  onOpenFontResolve: () => void;
  onOpenApiDocs: () => void;
  onOpenSettings: () => void;
  apiInfo: ApiServerInfo | null;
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
  onRescan,
  onSyncCloud,
  onOpenFontResolve,
  onOpenApiDocs,
  onOpenSettings,
  apiInfo,
  dockedEdge,
  onUndockEdge,
}) => {
  const { t } = useI18n();
  const isTauri = isTauriRuntime();

  return (
    <header
      onMouseDown={(e) => {
        if (!isTauri) return;
        const target = e.target as HTMLElement;
        if (target.closest("button, input, select, [data-no-drag]")) return;
        windowControls.startDragging().catch(() => {});
      }}
      onDoubleClick={(e) => {
        if (!isTauri || miniMode) return;
        const target = e.target as HTMLElement;
        if (target.closest("button, input, select, [data-no-drag]")) return;
        windowControls.toggleMaximize().catch(() => {});
      }}
      className="flex h-11 shrink-0 items-center justify-between border-b border-border bg-surface/85 px-3 select-none"
    >
      {/* Left: Brand Mark */}
      <div className="flex items-center gap-2 min-w-0">
        <img
          src="/favicon.svg"
          alt="ShibaFont"
          className="h-6 w-6 shrink-0 rounded-md shadow-card-rest"
        />
        <div className="flex items-baseline gap-1.5 min-w-0">
          <span className="text-[13px] font-semibold tracking-[-0.015em] text-foreground truncate">
            ShibaFont
          </span>
          {!miniMode && (
            <span className="hidden md:inline text-[11px] text-muted-foreground">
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
            className="inline-flex items-center gap-1 rounded-full border border-primary/40 bg-primary/15 px-2 py-0.5 text-[10.5px] font-medium text-primary hover:bg-primary/25 transition-colors"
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

            <Button
              variant="ghost"
              size="sm"
              onClick={onOpenFontResolve}
              title={t("title.resolveTooltip")}
              className="gap-1 text-xs"
            >
              <Wand2 className="h-3.5 w-3.5 text-primary" />
              <span className="hidden sm:inline">{t("title.resolve")}</span>
            </Button>

            <Button
              variant="ghost"
              size="sm"
              onClick={onOpenApiDocs}
              title={t("title.apiTooltip")}
              className="gap-1 text-xs"
            >
              <Webhook className="h-3.5 w-3.5" />
              <span className="hidden lg:inline">
                API{apiInfo?.running ? ` :${apiInfo.port}` : ""}
              </span>
            </Button>

            <div className="mx-0.5 h-3.5 w-px bg-border" />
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
          <>
            <div className="mx-0.5 h-3.5 w-px bg-border" />
            <button
              type="button"
              onClick={() => windowControls.minimize()}
              title={t("title.minimize")}
              className="inline-flex h-7 w-7 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
            >
              <Minus className="h-3.5 w-3.5" />
            </button>
            {!miniMode && (
              <button
                type="button"
                onClick={() => windowControls.toggleMaximize()}
                title={isMaximized ? t("title.restore") : t("title.maximize")}
                className="inline-flex h-7 w-7 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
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
              className="inline-flex h-7 w-7 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-destructive/15 hover:text-destructive"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </>
        )}
      </div>
    </header>
  );
};
