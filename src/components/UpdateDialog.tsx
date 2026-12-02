import React from "react";
import { ArrowDownToLine, ExternalLink, Loader2, SkipForward } from "lucide-react";
import { useI18n } from "../lib/i18n";
import type { UpdateCheckResult, UpdateDownloadProgress } from "../lib/updater";
import { Button } from "./ui/button";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "./ui/dialog";

interface UpdateDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  updateInfo: UpdateCheckResult | null;
  progress: UpdateDownloadProgress | null;
  installing: boolean;
  errorMsg: string | null;
  onConfirmInstall: () => void;
  onOpenReleasePage: () => void;
  onSkipVersion: () => void;
}

export const UpdateDialog: React.FC<UpdateDialogProps> = ({
  open,
  onOpenChange,
  updateInfo,
  progress,
  installing,
  errorMsg,
  onConfirmInstall,
  onOpenReleasePage,
  onSkipVersion,
}) => {
  const { t } = useI18n();
  if (!updateInfo) return null;

  const pct = progress?.percent ?? 0;
  const phaseLabel =
    progress?.phase === "installing"
      ? t("update.installing")
      : progress?.phase === "restarting"
        ? t("update.restarting")
        : t("update.downloading");

  return (
    <Dialog open={open} onOpenChange={(next) => !installing && onOpenChange(next)}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <ArrowDownToLine className="h-4 w-4 text-primary" />
            <span>{t("update.dialogTitle")}</span>
          </DialogTitle>
        </DialogHeader>

        <div className="mt-2 space-y-3 text-xs">
          <div className="flex items-center justify-between rounded-lg border border-border bg-card px-3 py-2">
            <span className="font-mono font-medium text-foreground">
              {t("update.versionChange", {
                cur: updateInfo.currentVersion,
                latest: updateInfo.latestVersion,
              })}
            </span>
            {updateInfo.publishedAt && (
              <span className="text-[11px] text-muted-foreground">
                {t("update.publishedAt", {
                  date: updateInfo.publishedAt.slice(0, 10),
                })}
              </span>
            )}
          </div>

          <div className="max-h-56 overflow-y-auto rounded-lg border border-border bg-background p-3 text-[12px] leading-relaxed text-foreground/90 select-text">
            <ReleaseNotesView notes={updateInfo.releaseNotes} emptyText={t("update.notesEmpty")} />
          </div>

          {progress && (
            <div className="space-y-1.5">
              <div className="flex items-center justify-between text-[11px] text-muted-foreground">
                <span>{phaseLabel}</span>
                <span className="font-mono">{pct}%</span>
              </div>
              <div className="h-1.5 w-full overflow-hidden rounded-full bg-muted">
                <div
                  className="h-full bg-primary transition-all duration-150"
                  style={{ width: `${pct}%` }}
                />
              </div>
            </div>
          )}

          {errorMsg && (
            <div className="rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-[11.5px] text-destructive">
              {errorMsg}
            </div>
          )}

          <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
            <Button
              size="sm"
              variant="ghost"
              disabled={installing}
              onClick={onSkipVersion}
              className="text-muted-foreground"
            >
              <SkipForward className="h-3.5 w-3.5" />
              <span>{t("update.skipVersion")}</span>
            </Button>

            <div className="flex items-center gap-1.5">
              <Button
                size="sm"
                variant="ghost"
                disabled={installing}
                onClick={() => onOpenChange(false)}
              >
                {t("update.later")}
              </Button>

              {updateInfo.canAutoUpdate ? (
                <Button size="sm" disabled={installing} onClick={onConfirmInstall}>
                  {installing ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <ArrowDownToLine className="h-3.5 w-3.5" />
                  )}
                  <span>{t("update.confirmInstall")}</span>
                </Button>
              ) : (
                <Button size="sm" onClick={onOpenReleasePage}>
                  <ExternalLink className="h-3.5 w-3.5" />
                  <span>{t("update.openRelease")}</span>
                </Button>
              )}
            </div>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
};

function renderInlineMarkdown(text: string): React.ReactNode {
  const parts = text.split(/(\*\*[^*]+\*\*|`[^`]+`)/g);
  return parts.map((part, idx) => {
    if (part.startsWith("**") && part.endsWith("**") && part.length > 4) {
      return (
        <strong key={idx} className="font-semibold text-foreground">
          {part.slice(2, -2)}
        </strong>
      );
    }
    if (part.startsWith("`") && part.endsWith("`") && part.length > 2) {
      return (
        <code
          key={idx}
          className="rounded bg-muted px-1 py-0.5 font-mono text-[11px] text-foreground"
        >
          {part.slice(1, -1)}
        </code>
      );
    }
    return <React.Fragment key={idx}>{part}</React.Fragment>;
  });
}

const ReleaseNotesView: React.FC<{ notes?: string; emptyText: string }> = ({
  notes,
  emptyText,
}) => {
  const trimmed = notes?.trim();
  if (!trimmed) {
    return <span className="text-muted-foreground">{emptyText}</span>;
  }

  const lines = trimmed.replace(/\r\n/g, "\n").split("\n");
  return (
    <div className="space-y-1.5">
      {lines.map((rawLine, idx) => {
        const line = rawLine.trim();
        if (!line) {
          return <div key={idx} className="h-1" />;
        }
        if (line === "---" || line === "***") {
          return <hr key={idx} className="my-2 border-border/70" />;
        }
        if (line.startsWith("### ")) {
          return (
            <div key={idx} className="pt-1 text-[11.5px] font-semibold text-foreground">
              {renderInlineMarkdown(line.slice(4))}
            </div>
          );
        }
        if (line.startsWith("## ") || line.startsWith("# ")) {
          const title = line.replace(/^#{1,2}\s+/, "");
          return (
            <div key={idx} className="pt-1 text-[12.5px] font-semibold text-foreground">
              {renderInlineMarkdown(title)}
            </div>
          );
        }
        if (line.startsWith("- ") || line.startsWith("* ")) {
          return (
            <div key={idx} className="flex items-start gap-1.5 pl-0.5">
              <span className="mt-1.5 h-1 w-1 shrink-0 rounded-full bg-primary/80" />
              <span className="flex-1">{renderInlineMarkdown(line.slice(2))}</span>
            </div>
          );
        }
        return <p key={idx}>{renderInlineMarkdown(line)}</p>;
      })}
    </div>
  );
};
