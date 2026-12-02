import React, { useEffect, useState } from "react";
import { CloudUpload, ShieldAlert, ShieldCheck } from "lucide-react";
import type { AppSettings, FontStats } from "../types";
import { useI18n } from "../lib/i18n";
import { cn } from "../lib/utils";
import { Button } from "./ui/button";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "./ui/dialog";

interface CloudSyncConfirmDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  settings: AppSettings;
  stats: FontStats;
  initialIncludeSystem: boolean;
  onConfirm: (includeSystem: boolean) => void;
}

export const CloudSyncConfirmDialog: React.FC<CloudSyncConfirmDialogProps> = ({
  open,
  onOpenChange,
  settings,
  stats,
  initialIncludeSystem,
  onConfirm,
}) => {
  const { t } = useI18n();
  const [includeSystem, setIncludeSystem] = useState(initialIncludeSystem);

  useEffect(() => {
    if (open) {
      setIncludeSystem(initialIncludeSystem);
    }
  }, [open, initialIncludeSystem]);

  const isWorkers = settings.syncMode === "cloud_api";
  const targetText = isWorkers
    ? `Workers API · ${settings.cloudApi.workerUrl || "-"}`
    : `R2 S3 · ${settings.r2.bucket || "-"} (${settings.r2.prefix || "shibafont/"})`;
  const safetyOn = Boolean(settings.r2?.onlyFreeCommercial);

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2 text-[15px]">
            <CloudUpload className="h-4 w-4 text-primary" />
            <span>{t("syncConfirm.title")}</span>
          </DialogTitle>
        </DialogHeader>

        <div className="mt-2 space-y-3 text-xs">
          <p className="leading-relaxed text-muted-foreground">
            {t("syncConfirm.desc")}
          </p>

          <div className="rounded-lg border border-border bg-card/75 p-3 space-y-2">
            <div className="flex items-center justify-between gap-2">
              <span className="text-[11px] text-muted-foreground shrink-0">
                {t("syncConfirm.targetLabel")}
              </span>
              <span
                title={targetText}
                className="truncate font-mono text-[11.5px] font-medium text-foreground"
              >
                {targetText}
              </span>
            </div>

            <div className="flex items-center justify-between gap-2">
              <span className="text-[11px] text-muted-foreground shrink-0">
                {t("syncConfirm.progressLabel")}
              </span>
              <span className="font-mono text-[11.5px] text-foreground tabular-nums">
                {t("syncConfirm.progressValue", {
                  synced: stats.syncedCount,
                  total: stats.total,
                })}
              </span>
            </div>
          </div>

          <div
            className={cn(
              "flex items-start gap-2 rounded-lg border px-3 py-2 text-[11px]",
              safetyOn
                ? "border-emerald-500/35 bg-emerald-500/10 text-emerald-600 dark:text-emerald-400"
                : "border-amber-500/35 bg-amber-500/10 text-amber-600 dark:text-amber-400"
            )}
          >
            {safetyOn ? (
              <ShieldCheck className="h-3.5 w-3.5 shrink-0 mt-0.5" />
            ) : (
              <ShieldAlert className="h-3.5 w-3.5 shrink-0 mt-0.5" />
            )}
            <span className="leading-snug">
              {safetyOn ? t("syncConfirm.safetyOn") : t("syncConfirm.safetyOff")}
            </span>
          </div>

          <label className="flex items-center gap-2 text-xs text-muted-foreground cursor-pointer select-none">
            <input
              type="checkbox"
              checked={includeSystem}
              onChange={(e) => setIncludeSystem(e.target.checked)}
              className="accent-[hsl(var(--primary))]"
            />
            <span>{t("syncConfirm.includeSystem")}</span>
          </label>

          <div className="flex items-center justify-end gap-2 pt-1">
            <Button
              type="button"
              size="sm"
              variant="ghost"
              onClick={() => onOpenChange(false)}
            >
              {t("common.cancel")}
            </Button>
            <Button
              type="button"
              size="sm"
              onClick={() => {
                onOpenChange(false);
                onConfirm(includeSystem);
              }}
              className="gap-1.5"
            >
              <CloudUpload className="h-3.5 w-3.5" />
              <span>{t("syncConfirm.confirmBtn")}</span>
            </Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
};
