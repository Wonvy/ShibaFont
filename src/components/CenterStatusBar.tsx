import React from "react";
import { ChevronRight, FolderOpen } from "lucide-react";
import type { FontRecord, WatchedFolder } from "../types";
import { revealInExplorer } from "../lib/tauri";
import { useI18n } from "../lib/i18n";

interface CenterStatusBarProps {
  hoveredFont: FontRecord | null;
  hoveredFolder?: WatchedFolder | null;
  selectedFont: FontRecord | null;
  shownCount: number;
  totalCount: number;
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export const CenterStatusBar: React.FC<CenterStatusBarProps> = ({
  hoveredFont,
  hoveredFolder = null,
  selectedFont,
  shownCount,
  totalCount,
}) => {
  const { t } = useI18n();
  const activeFont = hoveredFolder ? null : hoveredFont || selectedFont;
  const activePath = hoveredFolder?.path || activeFont?.filePath || "";

  const segments = React.useMemo(() => {
    if (!activePath) return [];
    const normalized = activePath.replace(/\\/g, "/");
    return normalized.split("/").filter(Boolean);
  }, [activePath]);

  const canRevealFolder =
    hoveredFolder && !hoveredFolder.id.startsWith("browser:");
  const canRevealFont =
    activeFont &&
    !activeFont.filePath.startsWith("cloud://") &&
    !activeFont.filePath.startsWith("blob:");
  const canReveal = Boolean(canRevealFolder || canRevealFont);

  return (
    <div className="flex h-7 shrink-0 items-center justify-between gap-2 bg-surface/45 px-4 text-[11px] text-muted-foreground tabular-nums select-none">
      {/* Left: Segmented Path Breadcrumb */}
      <div className="flex min-w-0 flex-1 items-center gap-1 overflow-hidden">
        {activePath ? (
          <>
            {canReveal && (
              <button
                type="button"
                onClick={() => revealInExplorer(activePath).catch(() => {})}
                title={t("ctx.openFolder")}
                className="mr-1 inline-flex shrink-0 items-center gap-1 rounded-md bg-muted/60 px-1.5 py-0.5 text-[10.5px] text-foreground hover:bg-accent hover:text-primary transition-colors"
              >
                <FolderOpen className="h-3 w-3 text-amber-500" />
              </button>
            )}
            <div
              className="flex min-w-0 items-center gap-0.5 overflow-hidden font-mono"
              title={activePath}
            >
              {segments.map((seg, idx) => {
                const isLast = idx === segments.length - 1;
                return (
                  <React.Fragment key={`${seg}-${idx}`}>
                    {idx > 0 && (
                      <ChevronRight className="h-3 w-3 shrink-0 opacity-45" />
                    )}
                    <span
                      className={
                        isLast
                          ? "truncate font-medium text-foreground"
                          : "truncate text-muted-foreground/85"
                      }
                    >
                      {seg}
                    </span>
                  </React.Fragment>
                );
              })}
            </div>
          </>
        ) : (
          <span className="truncate">{t("centerBar.hoverHint")}</span>
        )}
      </div>

      {/* Right: Clean Metadata */}
      {hoveredFolder ? (
        <div className="hidden sm:flex shrink-0 items-center gap-2 font-mono text-[10.5px]">
          <span className="max-w-[160px] truncate text-foreground/85">
            {hoveredFolder.name}
          </span>
          <span className="text-muted-foreground/45">·</span>
          <span>
            {t("settings.fontsUnit", { count: hoveredFolder.fontCount })}
          </span>
        </div>
      ) : activeFont ? (
        <div className="hidden sm:flex shrink-0 items-center gap-2 font-mono text-[10.5px]">
          <span className="uppercase text-foreground/85">
            {activeFont.fileExt}
          </span>
          <span className="text-muted-foreground/45">·</span>
          <span>{formatBytes(activeFont.fileSize)}</span>
          <span className="text-muted-foreground/45">·</span>
          <span>W{activeFont.weightClass}</span>
          <span className="text-muted-foreground/45">·</span>
          <span className="max-w-[160px] truncate text-muted-foreground">
            {activeFont.postscriptName}
          </span>
        </div>
      ) : (
        <div className="shrink-0 font-mono text-[10.5px]">
          {t("status.summary", { shown: shownCount, total: totalCount })}
        </div>
      )}
    </div>
  );
};
