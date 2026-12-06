import React from "react";
import { CheckCircle2, Loader2, X } from "lucide-react";
import type { TaskProgressEvent } from "../types";
import { useI18n } from "../lib/i18n";
import { cn } from "../lib/utils";

export function useTaskProgressLabel() {
  const { t } = useI18n();
  return (kind: string) => {
    if (kind === "migrate") return t("progress.migrating");
    if (kind === "publish_index") return t("progress.publishingIndex");
    if (kind === "unsync") return t("progress.unsyncing");
    if (kind === "sync" || kind === "cloud_sync") return t("progress.syncing");
    return t("progress.scanning");
  };
}

interface TaskProgressBarProps {
  /** Backend task progress (scan / sync / unsync / publish). */
  progress?: TaskProgressEvent | null;
  /** Or a local progress, e.g. a batch of curate writes. total 0 = indeterminate. */
  local?: { label: string; detail?: string; current: number; total: number } | null;
  cancelling?: boolean;
  onCancel?: () => void;
  className?: string;
  /** "compact" = single-line status-bar pill. */
  variant?: "default" | "compact";
}

export const TaskProgressBar: React.FC<TaskProgressBarProps> = ({
  progress,
  local,
  cancelling = false,
  onCancel,
  className,
  variant = "default",
}) => {
  const { t } = useI18n();
  const getLabel = useTaskProgressLabel();
  if (!progress && !local) return null;

  const label = progress ? getLabel(progress.kind) : local!.label;
  const rawDetail = progress ? progress.currentItem || progress.phase : local!.detail || "";
  const detail =
    rawDetail && !/^(complete|done|finished)$/i.test(rawDetail.trim()) ? rawDetail : "";
  const current = progress ? progress.current : local!.current;
  const total = progress ? progress.total : local!.total;
  const done = progress ? progress.done : false;
  const pct = total > 0 ? Math.min(100, Math.round((current / total) * 100)) : 0;
  const canCancel = Boolean(progress && !done && onCancel);

  if (variant === "compact") {
    return (
      <div
        title={detail || label}
        className={cn(
          "flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-[11.5px] leading-none transition-colors",
          done
            ? "border-emerald-500/25 bg-emerald-500/10 text-emerald-600 dark:text-emerald-400"
            : "border-primary/20 bg-primary/8 text-foreground",
          className
        )}
      >
        {done ? (
          <CheckCircle2 className="h-3 w-3 shrink-0 text-emerald-500" />
        ) : (
          <Loader2 className="h-3 w-3 shrink-0 animate-spin text-primary" />
        )}
        <span className={cn("shrink-0 font-medium", done ? "text-emerald-600 dark:text-emerald-400" : "text-primary")}>
          {label}
        </span>
        {total > 0 ? (
          <>
            <div className="h-1.5 w-16 shrink-0 overflow-hidden rounded-full bg-background/80">
              <div
                className={cn(
                  "h-full rounded-full transition-all duration-150",
                  done ? "bg-emerald-500" : "bg-primary"
                )}
                style={{ width: `${pct}%` }}
              />
            </div>
            <span className="shrink-0 font-mono text-[11px] tabular-nums text-muted-foreground">
              {current}/{total}
            </span>
          </>
        ) : !done ? (
          <div className="relative h-1.5 w-12 shrink-0 overflow-hidden rounded-full bg-background/80">
            <div className="absolute inset-y-0 left-0 w-1/2 animate-pulse rounded-full bg-primary/75" />
          </div>
        ) : null}
        {canCancel && (
          <button
            type="button"
            disabled={cancelling}
            onClick={onCancel}
            title={t("progress.cancel")}
            className="ml-0.5 rounded-full p-0.5 text-muted-foreground transition-colors hover:bg-destructive/15 hover:text-destructive disabled:opacity-50"
          >
            <X className="h-3 w-3" />
          </button>
        )}
      </div>
    );
  }

  return (
    <div
      className={cn(
        "flex items-center gap-3 rounded-xl bg-surface/90 px-3.5 py-2 text-[12px] shadow-card-rest",
        className
      )}
    >
      {done ? (
        <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-emerald-500" />
      ) : (
        <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-primary" />
      )}
      <span className="shrink-0 font-medium text-foreground">{label}</span>
      <span className="flex-1 truncate font-mono text-[12px] text-muted-foreground">
        {detail}
      </span>
      <div className="relative h-1.5 w-28 shrink-0 overflow-hidden rounded-full bg-background/80">
        {total > 0 ? (
          <div
            className={cn(
              "h-full transition-all duration-150",
              done ? "bg-emerald-500" : "bg-primary"
            )}
            style={{ width: `${pct}%` }}
          />
        ) : (
          <div className="absolute inset-y-0 left-0 w-1/3 animate-pulse rounded-full bg-primary/70" />
        )}
      </div>
      {total > 0 && (
        <span className="shrink-0 font-mono text-[12px] tabular-nums text-muted-foreground">
          {current}/{total}
        </span>
      )}
      {canCancel && (
        <button
          type="button"
          disabled={cancelling}
          onClick={onCancel}
          className="inline-flex items-center gap-1 rounded-md bg-muted/80 px-2 py-0.5 text-[12px] text-muted-foreground transition-colors hover:bg-destructive/15 hover:text-destructive disabled:opacity-50"
        >
          <X className="h-3 w-3" />
          <span>{cancelling ? t("progress.cancelling") : t("progress.cancel")}</span>
        </button>
      )}
    </div>
  );
};
