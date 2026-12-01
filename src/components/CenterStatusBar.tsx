import React from "react";
import { ChevronRight, FolderOpen } from "lucide-react";
import type { FontRecord } from "../types";
import { revealInExplorer } from "../lib/tauri";
import { useI18n } from "../lib/i18n";

interface CenterStatusBarProps {
  hoveredFont: FontRecord | null;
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
  selectedFont,
  shownCount,
  totalCount,
}) => {
  const { t } = useI18n();
  const activeFont = hoveredFont || selectedFont;

  const segments = React.useMemo(() => {
    if (!activeFont?.filePath) return [];
    const normalized = activeFont.filePath.replace(/\\/g, "/");
    return normalized.split("/").filter(Boolean);
  }, [activeFont?.filePath]);

  const canReveal =
    activeFont &&
    !activeFont.filePath.startsWith("cloud://") &&
    !activeFont.filePath.startsWith("blob:");

  return (
    <div className="flex h-7 shrink-0 items-center justify-between gap-2 border-t border-border bg-surface/50 px-3 text-[11px] text-muted-foreground tabular-nums select-none">
      {/* Left: Segmented Path Breadcrumb */}
      <div className="flex min-w-0 flex-1 items-center gap-1 overflow-hidden">
        {activeFont ? (
          <>
            {canReveal && (
              <button
                type="button"
                onClick={() => revealInExplorer(activeFont.filePath).catch(() => {})}
                title={t("ctx.openFolder")}
                className="mr-1 inline-flex shrink-0 items-center gap-1 rounded border border-border/80 bg-card px-1.5 py-0.5 text-[10.5px] text-foreground hover:border-primary/50 hover:text-primary transition-colors"
              >
                <FolderOpen className="h-3 w-3 text-amber-500" />
              </button>
            )}
            <div
              className="flex min-w-0 items-center gap-0.5 overflow-hidden font-mono"
              title={activeFont.filePath}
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

      {/* Right: Segmented Metadata Columns */}
      {activeFont ? (
        <div className="hidden sm:flex shrink-0 items-center divide-x divide-border font-mono text-[10.5px]">
          <span className="px-2 uppercase text-foreground/85">
            {activeFont.fileExt}
          </span>
          <span className="px-2">{formatBytes(activeFont.fileSize)}</span>
          <span className="px-2">W{activeFont.weightClass}</span>
          <span className="pl-2 max-w-[160px] truncate text-muted-foreground">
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
