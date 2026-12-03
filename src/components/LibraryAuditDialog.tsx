import React, { useCallback, useEffect, useState } from "react";
import {
  AlertTriangle,
  CopyCheck,
  FolderOpen,
  HardDrive,
  RefreshCw,
  ShieldAlert,
  Trash2,
  X,
} from "lucide-react";
import type { FontRecord, LibraryAuditReport } from "../types";
import { auditFontLibrary, removeFontEntry, revealInExplorer } from "../lib/tauri";
import { useI18n } from "../lib/i18n";

interface LibraryAuditDialogProps {
  open: boolean;
  onClose: () => void;
  onLibraryChanged: () => void;
  onToast?: (msg: string, isError?: boolean) => void;
}

type AuditTab = "duplicates" | "conflicts" | "missing";

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

export const LibraryAuditDialog: React.FC<LibraryAuditDialogProps> = ({
  open,
  onClose,
  onLibraryChanged,
  onToast,
}) => {
  const { t } = useI18n();
  const [report, setReport] = useState<LibraryAuditReport | null>(null);
  const [loading, setLoading] = useState(false);
  const [tab, setTab] = useState<AuditTab>("duplicates");
  const [busyId, setBusyId] = useState<string | null>(null);
  const [cleaningMissing, setCleaningMissing] = useState(false);

  const loadAudit = useCallback(async () => {
    setLoading(true);
    try {
      const res = await auditFontLibrary();
      setReport(res);
    } catch (err) {
      onToast?.(String(err), true);
    } finally {
      setLoading(false);
    }
  }, [onToast]);

  useEffect(() => {
    if (open) {
      void loadAudit();
    }
  }, [open, loadAudit]);

  if (!open) return null;

  const handleRemove = async (font: FontRecord, deleteFile: boolean) => {
    if (deleteFile) {
      const confirmed = window.confirm(
        t("audit.deleteConfirm", { name: font.fileName })
      );
      if (!confirmed) return;
    }
    setBusyId(font.id);
    try {
      await removeFontEntry(font.id, deleteFile);
      await loadAudit();
      onLibraryChanged();
    } catch (err) {
      onToast?.(String(err), true);
    } finally {
      setBusyId(null);
    }
  };

  const handleCleanAllMissing = async () => {
    if (!report || report.missingFiles.length === 0) return;
    setCleaningMissing(true);
    try {
      for (const f of report.missingFiles) {
        await removeFontEntry(f.id, false);
      }
      await loadAudit();
      onLibraryChanged();
    } catch (err) {
      onToast?.(String(err), true);
    } finally {
      setCleaningMissing(false);
    }
  };

  const dupCount = report?.exactDuplicates.length ?? 0;
  const conflictCount = report?.nameConflicts.length ?? 0;
  const missingCount = report?.missingFiles.length ?? 0;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/65 backdrop-blur-sm p-4"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="w-full max-w-4xl max-h-[86vh] flex flex-col rounded-xl bg-popover border border-border shadow-2xl overflow-hidden animate-in fade-in zoom-in-95 duration-150">
        {/* Header */}
        <div className="px-5 py-3.5 border-b border-border flex items-center justify-between bg-card/70">
          <div className="flex items-center gap-2.5">
            <div className="w-8 h-8 rounded-lg bg-amber-500/15 text-amber-500 flex items-center justify-center">
              <ShieldAlert className="w-4 h-4" />
            </div>
            <div>
              <h2 className="text-[14px] font-semibold text-foreground leading-tight">
                {t("audit.title")}
              </h2>
              <p className="text-[12px] text-muted-foreground mt-0.5">
                {t("audit.subtitle")}
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={loadAudit}
              disabled={loading}
              className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-md border border-border bg-surface hover:bg-accent text-[12px] text-foreground transition-colors disabled:opacity-50"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loading ? "animate-spin" : ""}`} />
              {t("audit.refresh")}
            </button>
            <button
              type="button"
              onClick={onClose}
              className="p-1.5 rounded-md text-muted-foreground hover:text-foreground hover:bg-accent transition-colors"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Summary KPI Strip */}
        <div className="px-5 py-3 border-b border-border/80 bg-surface/50 grid grid-cols-2 md:grid-cols-4 gap-2.5">
          <div className="rounded-lg border border-border/70 bg-card/80 px-3 py-2">
            <div className="text-[12px] text-muted-foreground uppercase tracking-wide">
              {t("audit.reclaimable")}
            </div>
            <div className="text-[15px] font-semibold text-amber-400 mt-0.5">
              {formatBytes(report?.reclaimableBytes ?? 0)}
            </div>
          </div>

          <button
            type="button"
            onClick={() => setTab("duplicates")}
            className={`text-left rounded-lg border px-3 py-2 transition-colors ${
              tab === "duplicates"
                ? "border-primary/60 bg-primary/10"
                : "border-border/70 bg-card/80 hover:bg-accent/50"
            }`}
          >
            <div className="text-[12px] font-medium text-foreground">
              {t("audit.tabDuplicates", { count: dupCount })}
            </div>
            <div className="text-[12px] text-muted-foreground mt-0.5">SHA-256 Exact</div>
          </button>

          <button
            type="button"
            onClick={() => setTab("conflicts")}
            className={`text-left rounded-lg border px-3 py-2 transition-colors ${
              tab === "conflicts"
                ? "border-primary/60 bg-primary/10"
                : "border-border/70 bg-card/80 hover:bg-accent/50"
            }`}
          >
            <div className="text-[12px] font-medium text-foreground">
              {t("audit.tabConflicts", { count: conflictCount })}
            </div>
            <div className="text-[12px] text-muted-foreground mt-0.5">PostScript ID</div>
          </button>

          <button
            type="button"
            onClick={() => setTab("missing")}
            className={`text-left rounded-lg border px-3 py-2 transition-colors ${
              tab === "missing"
                ? "border-primary/60 bg-primary/10"
                : "border-border/70 bg-card/80 hover:bg-accent/50"
            }`}
          >
            <div className="text-[12px] font-medium text-foreground">
              {t("audit.tabMissing", { count: missingCount })}
            </div>
            <div className="text-[12px] text-muted-foreground mt-0.5">Broken Local Paths</div>
          </button>
        </div>

        {/* Content */}
        <div className="flex-1 overflow-y-auto p-4 space-y-3">
          {loading && !report ? (
            <div className="py-16 text-center text-[12px] text-muted-foreground">
              {t("common.loading")}
            </div>
          ) : tab === "duplicates" ? (
            dupCount === 0 ? (
              <div className="py-14 flex flex-col items-center justify-center text-muted-foreground">
                <CopyCheck className="w-8 h-8 mb-2 text-emerald-500/70" />
                <div className="text-[12px]">{t("audit.empty")}</div>
              </div>
            ) : (
              report!.exactDuplicates.map((group) => (
                <div
                  key={group.key}
                  className="rounded-lg border border-border bg-card/60 overflow-hidden"
                >
                  <div className="px-3.5 py-2 bg-surface/60 border-b border-border/70 flex items-center justify-between text-[12px]">
                    <span className="font-medium text-foreground truncate">
                      {group.label} ·{" "}
                      <span className="font-mono text-muted-foreground">
                        {group.key.slice(0, 12)}
                      </span>
                    </span>
                    <span className="text-muted-foreground shrink-0">
                      {group.fonts.length}× ({formatBytes(group.totalBytes)})
                    </span>
                  </div>
                  <div className="divide-y divide-border/50">
                    {group.fonts.map((f) => {
                      const isSystem = f.sourceType === "system";
                      return (
                        <div
                          key={f.id}
                          className="px-3.5 py-2 flex items-center justify-between gap-3 text-[12px]"
                        >
                          <div className="min-w-0 flex-1">
                            <div className="flex items-center gap-2">
                              <span className="font-medium text-foreground truncate">
                                {f.displayName}
                              </span>
                              <span
                                className={`px-1.5 py-0.5 rounded text-[12px] ${
                                  isSystem
                                    ? "bg-amber-500/15 text-amber-400"
                                    : "bg-primary/15 text-primary"
                                }`}
                              >
                                {isSystem ? t("audit.systemProtected") : f.sourceType}
                              </span>
                            </div>
                            <div className="text-[12px] font-mono text-muted-foreground truncate mt-0.5">
                              {f.filePath}
                            </div>
                          </div>

                          <div className="flex items-center gap-1.5 shrink-0">
                            <button
                              type="button"
                              onClick={() => revealInExplorer(f.filePath)}
                              title={t("menu.reveal")}
                              className="p-1.5 rounded hover:bg-accent text-muted-foreground hover:text-foreground transition-colors"
                            >
                              <FolderOpen className="w-3.5 h-3.5" />
                            </button>
                            <button
                              type="button"
                              disabled={busyId === f.id}
                              onClick={() => handleRemove(f, false)}
                              className="px-2 py-1 rounded border border-border text-[12px] hover:bg-accent text-foreground transition-colors disabled:opacity-50"
                            >
                              {t("audit.removeEntry")}
                            </button>
                            {!isSystem && (
                              <button
                                type="button"
                                disabled={busyId === f.id}
                                onClick={() => handleRemove(f, true)}
                                className="inline-flex items-center gap-1 px-2 py-1 rounded bg-destructive/15 text-destructive hover:bg-destructive/25 text-[12px] font-medium transition-colors disabled:opacity-50"
                              >
                                <Trash2 className="w-3 h-3" />
                                {t("audit.deleteFile")}
                              </button>
                            )}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>
              ))
            )
          ) : tab === "conflicts" ? (
            conflictCount === 0 ? (
              <div className="py-14 flex flex-col items-center justify-center text-muted-foreground">
                <CopyCheck className="w-8 h-8 mb-2 text-emerald-500/70" />
                <div className="text-[12px]">{t("audit.empty")}</div>
              </div>
            ) : (
              report!.nameConflicts.map((group) => (
                <div
                  key={group.key}
                  className="rounded-lg border border-border bg-card/60 overflow-hidden"
                >
                  <div className="px-3.5 py-2 bg-surface/60 border-b border-border/70 flex items-center justify-between text-[12px]">
                    <span className="font-mono font-medium text-amber-400">
                      {group.label}
                    </span>
                    <span className="text-muted-foreground">
                      {group.fonts.length} files
                    </span>
                  </div>
                  <div className="divide-y divide-border/50">
                    {group.fonts.map((f) => (
                      <div
                        key={f.id}
                        className="px-3.5 py-2 flex items-center justify-between gap-3 text-[12px]"
                      >
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-2">
                            <span className="font-medium text-foreground">
                              {f.displayName}
                            </span>
                            <span className="text-[12px] text-muted-foreground">
                              {f.version || f.fileExt.toUpperCase()} · {formatBytes(f.fileSize)}
                            </span>
                          </div>
                          <div className="text-[12px] font-mono text-muted-foreground truncate mt-0.5">
                            {f.filePath}
                          </div>
                        </div>
                        <div className="flex items-center gap-1.5 shrink-0">
                          <button
                            type="button"
                            onClick={() => revealInExplorer(f.filePath)}
                            className="p-1.5 rounded hover:bg-accent text-muted-foreground hover:text-foreground"
                          >
                            <FolderOpen className="w-3.5 h-3.5" />
                          </button>
                          <button
                            type="button"
                            disabled={busyId === f.id}
                            onClick={() => handleRemove(f, false)}
                            className="px-2 py-1 rounded border border-border text-[12px] hover:bg-accent"
                          >
                            {t("audit.removeEntry")}
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              ))
            )
          ) : missingCount === 0 ? (
            <div className="py-14 flex flex-col items-center justify-center text-muted-foreground">
              <HardDrive className="w-8 h-8 mb-2 text-emerald-500/70" />
              <div className="text-[12px]">{t("audit.empty")}</div>
            </div>
          ) : (
            <div className="space-y-2.5">
              <div className="flex justify-end">
                <button
                  type="button"
                  disabled={cleaningMissing}
                  onClick={handleCleanAllMissing}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md bg-destructive text-destructive-foreground text-[12px] font-medium hover:bg-destructive/90 transition-colors disabled:opacity-50"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                  {t("audit.cleanMissing")}
                </button>
              </div>
              <div className="rounded-lg border border-border divide-y divide-border/50 bg-card/60">
                {report!.missingFiles.map((f) => (
                  <div
                    key={f.id}
                    className="px-3.5 py-2 flex items-center justify-between gap-3 text-[12px]"
                  >
                    <div className="min-w-0 flex-1 flex items-start gap-2">
                      <AlertTriangle className="w-3.5 h-3.5 text-amber-400 shrink-0 mt-0.5" />
                      <div className="min-w-0">
                        <div className="font-medium text-foreground truncate">
                          {f.displayName}
                        </div>
                        <div className="text-[12px] font-mono text-muted-foreground truncate">
                          {f.filePath}
                        </div>
                      </div>
                    </div>
                    <button
                      type="button"
                      disabled={busyId === f.id}
                      onClick={() => handleRemove(f, false)}
                      className="px-2 py-1 rounded border border-border text-[12px] hover:bg-accent shrink-0"
                    >
                      {t("audit.removeEntry")}
                    </button>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
