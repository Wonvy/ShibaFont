import React from "react";
import { AlertTriangle, Monitor, ShieldAlert, ShieldCheck } from "lucide-react";
import type { FontRecord } from "../types";
import type { AutoFilterState } from "../lib/fontClassifier";
import { useI18n } from "../lib/i18n";
import { cn } from "../lib/utils";

interface SystemFontCardProps {
  font: FontRecord;
  onQuickFilter?: (patch: Partial<AutoFilterState>) => void;
}

function osLabel(os: string): string {
  if (os === "windows") return "Windows";
  if (os === "macos") return "macOS";
  return "Linux";
}

/**
 * Displays Windows / macOS default system font origin and commercial-use guidance
 * when `font.systemFont` matches the built-in OS font catalog.
 */
export const SystemFontCard: React.FC<SystemFontCardProps> = ({
  font,
  onQuickFilter,
}) => {
  const { t, locale } = useI18n();
  const sf = font.systemFont;
  if (!sf) return null;

  const isEn = locale.startsWith("en");
  const hasWin = sf.platforms.includes("windows");
  const hasMac = sf.platforms.includes("macos");
  const interactive = Boolean(onQuickFilter);
  const note = isEn ? sf.noteEn : sf.noteZh;

  const statusMeta = sf.crossPlatformMismatch
    ? {
        icon: <AlertTriangle className="h-3 w-3 shrink-0" />,
        label: t("sysFont.statusCrossPlatform"),
        cls: "bg-amber-500/15 text-amber-800 dark:text-amber-300",
      }
    : sf.commercialPolicy === "open_source"
      ? {
          icon: <ShieldCheck className="h-3 w-3 shrink-0" />,
          label: t("sysFont.statusOpenSource"),
          cls: "bg-emerald-500/15 text-emerald-700 dark:text-emerald-400",
        }
      : sf.commercialOnCurrentOs
        ? {
            icon: <ShieldCheck className="h-3 w-3 shrink-0" />,
            label: t("sysFont.statusOsCommercial"),
            cls: "bg-teal-500/15 text-teal-700 dark:text-teal-400",
          }
        : {
            icon: <ShieldAlert className="h-3 w-3 shrink-0" />,
            label: t("sysFont.statusRestricted"),
            cls: "bg-rose-500/15 text-rose-700 dark:text-rose-400",
          };

  const platformsText = sf.platforms.map(osLabel).join(" / ");

  return (
    <div className="rounded-xl bg-background/50 p-3.5 space-y-2.5 text-xs">
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-1.5 text-[12px] font-semibold tracking-[-0.01em] text-foreground/85">
          <Monitor className="h-3.5 w-3.5 text-primary" />
          <span>{t("sysFont.title")}</span>
        </div>
        <div className="flex items-center gap-1">
          {hasWin && (
            <button
              type="button"
              disabled={!interactive}
              title={interactive ? t("sysFont.filterWindows") : undefined}
              onClick={() => onQuickFilter?.({ systemOs: "windows" })}
              className={cn(
                "rounded-md bg-sky-500/12 px-1.5 py-0.5 font-mono text-[11px] font-medium text-sky-700 dark:text-sky-400 transition-colors",
                interactive ? "hover:bg-sky-500/20 cursor-pointer" : "cursor-default"
              )}
            >
              Windows
            </button>
          )}
          {hasMac && (
            <button
              type="button"
              disabled={!interactive}
              title={interactive ? t("sysFont.filterMacos") : undefined}
              onClick={() => onQuickFilter?.({ systemOs: "macos" })}
              className={cn(
                "rounded-md bg-violet-500/12 px-1.5 py-0.5 font-mono text-[11px] font-medium text-violet-700 dark:text-violet-400 transition-colors",
                interactive ? "hover:bg-violet-500/20 cursor-pointer" : "cursor-default"
              )}
            >
              macOS
            </button>
          )}
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-1.5">
        <span
          className={cn(
            "inline-flex items-center gap-1 rounded-md px-2 py-0.5 text-[11px] font-medium",
            statusMeta.cls
          )}
        >
          {statusMeta.icon}
          <span>{statusMeta.label}</span>
        </span>
        {hasWin && hasMac && interactive && (
          <button
            type="button"
            onClick={() => onQuickFilter?.({ systemOs: "both_os" })}
            className="rounded-md bg-surface/75 px-1.5 py-0.5 text-[11px] text-muted-foreground hover:bg-accent/80 hover:text-foreground transition-colors"
          >
            {t("sysFont.sharedBadge")}
          </button>
        )}
      </div>

      {sf.crossPlatformMismatch && (
        <div className="flex items-start gap-2 rounded-lg bg-amber-500/10 px-2.5 py-2 text-[11.5px] leading-relaxed text-amber-800 dark:text-amber-300">
          <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
          <span>
            {t("sysFont.crossPlatformBanner", {
              platforms: platformsText,
              currentOs: osLabel(sf.currentOs),
            })}
          </span>
        </div>
      )}

      {sf.vendor && (
        <div className="flex items-center gap-2 text-[11.5px]">
          <span className="shrink-0 text-muted-foreground">{t("sysFont.vendor")}</span>
          <span className="min-w-0 truncate text-foreground/90">{sf.vendor}</span>
        </div>
      )}

      {note && (
        <p className="text-[11.5px] leading-relaxed text-muted-foreground">
          {note}
        </p>
      )}
    </div>
  );
};
