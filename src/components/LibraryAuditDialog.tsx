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
import {
  auditFontLibrary,
  batchRemoveFontEntries,
  removeFontEntry,
  revealInExplorer,
} from "../lib/tauri";
import { useI18n } from "../lib/i18n";

function parseVersionTuple(version?: string | null): number[] {
  if (!version) return [];
  const matches = version.match(/\d+/g);
  if (!matches) return [];
  return matches.slice(0, 4).map((n) => Number(n) || 0);
}

function compareFontVersionsDesc(a?: string | null, b?: string | null): number {
  const va = parseVersionTuple(a);
  const vb = parseVersionTuple(b);
  const len = Math.max(va.length, vb.length);
  for (let i = 0; i < len; i++) {
    const da = va[i] ?? 0;
    const db = vb[i] ?? 0;
    if (da !== db) return db - da;
  }
  return 0;
}

function formatExtRank(ext: string): number {
  const e = ext.toLowerCase();
  if (e === "otf") return 0;
  if (e === "ttf") return 1;
  if (e === "ttc") return 2;
  return 3;
}

function sortConflictGroupKeepNewest(fonts: FontRecord[]): FontRecord[] {
  return [...fonts].sort((a, b) => {
    const aSys = a.sourceType === "system" || a.isInstalled ? 0 : 1;
    const bSys = b.sourceType === "system" || b.isInstalled ? 0 : 1;
    if (aSys !== bSys) return aSys - bSys;
    const verCmp = compareFontVersionsDesc(a.version, b.version);
    if (verCmp !== 0) return verCmp;
    const extCmp = formatExtRank(a.fileExt) - formatExtRank(b.fileExt);
    if (extCmp !== 0) return extCmp;
    if (b.fileSize !== a.fileSize) return b.fileSize - a.fileSize;
    return a.filePath.length - b.filePath.length;
  });
}

function sortExactDupGroup(fonts: FontRecord[]): FontRecord[] {
  return [...fonts].sort((a, b) => {
    const aSys = a.sourceType === "system" || a.isInstalled ? 0 : 1;
    const bSys = b.sourceType === "system" || b.isInstalled ? 0 : 1;
    if (aSys !== bSys) return aSys - bSys;
    return a.filePath.length - b.filePath.length;
  });
}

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
  const [cleaningFormat, setCleaningFormat] = useState(false);
  const [deleteDiskOnBatch, setDeleteDiskOnBatch] = useState(false);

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
      await batchRemoveFontEntries(
        report.missingFiles.map((f) => f.id),
        false,
        false
      );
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

  const isRemovableLocal = (f: FontRecord) =>
    f.sourceType !== "system" &&
    !f.isInstalled &&
    !f.filePath.startsWith("cloud://") &&
    !f.filePath.startsWith("public://");

  const collectFormatTargets = (
    mode: "keep_newest" | "keep_otf" | "keep_ttf" | "drop_woff2"
  ): FontRecord[] => {
    if (!report) return [];
    const seen = new Set<string>();
    const out: FontRecord[] = [];
    if (mode === "keep_newest") {
      for (const g of report.nameConflicts) {
        if (g.fonts.length <= 1) continue;
        const sorted = sortConflictGroupKeepNewest(g.fonts);
        const keeper = sorted[0];
        for (const f of sorted.slice(1)) {
          if (f.id !== keeper.id && isRemovableLocal(f) && !seen.has(f.id)) {
            seen.add(f.id);
            out.push(f);
          }
        }
      }
      return out;
    }
    if (mode === "drop_woff2") {
      for (const g of [...report.nameConflicts, ...report.exactDuplicates]) {
        for (const f of g.fonts) {
          if (f.fileExt.toLowerCase() === "woff2" && isRemovableLocal(f) && !seen.has(f.id)) {
            seen.add(f.id);
            out.push(f);
          }
        }
      }
      return out;
    }
    const rank = (ext: string) => {
      const e = ext.toLowerCase();
      if (mode === "keep_otf") {
        if (e === "otf") return 0;
        if (e === "ttf") return 1;
        if (e === "ttc") return 2;
        return 3;
      }
      if (e === "ttf") return 0;
      if (e === "otf") return 1;
      if (e === "ttc") return 2;
      return 3;
    };
    for (const g of report.nameConflicts) {
      const exts = new Set(g.fonts.map((f) => f.fileExt.toLowerCase()));
      if (exts.size <= 1) continue;
      const sorted = [...g.fonts].sort((a, b) => {
        const aSys = a.sourceType === "system" || a.isInstalled ? 0 : 1;
        const bSys = b.sourceType === "system" || b.isInstalled ? 0 : 1;
        if (aSys !== bSys) return aSys - bSys;
        const r = rank(a.fileExt) - rank(b.fileExt);
        if (r !== 0) return r;
        const verCmp = compareFontVersionsDesc(a.version, b.version);
        if (verCmp !== 0) return verCmp;
        return b.fileSize - a.fileSize;
      });
      const keeper = sorted[0];
      for (const f of sorted.slice(1)) {
        if (f.id !== keeper.id && isRemovableLocal(f) && !seen.has(f.id)) {
          seen.add(f.id);
          out.push(f);
        }
      }
    }
    return out;
  };

  const keepNewestTargets = collectFormatTargets("keep_newest");
  const keepNewestBytes = keepNewestTargets.reduce((s, f) => s + (f.fileSize || 0), 0);
  const keepOtfTargets = collectFormatTargets("keep_otf");
  const keepTtfTargets = collectFormatTargets("keep_ttf");
  const woff2Targets = collectFormatTargets("drop_woff2");

  const exactDupTargets = (() => {
    if (!report) return [] as FontRecord[];
    const seen = new Set<string>();
    const out: FontRecord[] = [];
    for (const g of report.exactDuplicates) {
      if (g.fonts.length <= 1) continue;
      const sorted = sortExactDupGroup(g.fonts);
      const keeper = sorted[0];
      for (const f of sorted.slice(1)) {
        if (f.id !== keeper.id && isRemovableLocal(f) && !seen.has(f.id)) {
          seen.add(f.id);
          out.push(f);
        }
      }
    }
    return out;
  })();
  const exactDupBytes = exactDupTargets.reduce((s, f) => s + (f.fileSize || 0), 0);

  const handleBatchExactClean = async () => {
    if (exactDupTargets.length === 0) return;
    const confirmed = window.confirm(
      t("audit.batchCleanupConfirm", {
        count: exactDupTargets.length,
        size: formatBytes(exactDupBytes),
        diskNote: deleteDiskOnBatch ? t("audit.batchCleanupDiskNote") : "",
      })
    );
    if (!confirmed) return;
    setCleaningFormat(true);
    try {
      const res = await batchRemoveFontEntries(
        exactDupTargets.map((f) => f.id),
        deleteDiskOnBatch,
        true
      );
      await loadAudit();
      onLibraryChanged();
      onToast?.(
        res.movedToTrash
          ? t("audit.batchCleanupTrashDone", {
              count: res.removed,
              size: formatBytes(res.freedBytes),
            })
          : t("audit.batchCleanupDone", { count: res.removed })
      );
    } catch (err) {
      onToast?.(String(err), true);
    } finally {
      setCleaningFormat(false);
    }
  };

  const handleBatchFormatClean = async (
    mode: "keep_newest" | "keep_otf" | "keep_ttf" | "drop_woff2"
  ) => {
    const targets = collectFormatTargets(mode);
    if (targets.length === 0) return;
    const totalBytes = targets.reduce((s, f) => s + (f.fileSize || 0), 0);
    const confirmed = window.confirm(
      t("audit.batchCleanupConfirm", {
        count: targets.length,
        size: formatBytes(totalBytes),
        diskNote: deleteDiskOnBatch ? t("audit.batchCleanupDiskNote") : "",
      })
    );
    if (!confirmed) return;
    setCleaningFormat(true);
    try {
      const res = await batchRemoveFontEntries(
        targets.map((f) => f.id),
        deleteDiskOnBatch,
        true
      );
      await loadAudit();
      onLibraryChanged();
      onToast?.(
        res.movedToTrash
          ? t("audit.batchCleanupTrashDone", {
              count: res.removed,
              size: formatBytes(res.freedBytes),
            })
          : t("audit.batchCleanupDone", { count: res.removed })
      );
    } catch (err) {
      onToast?.(String(err), true);
    } finally {
      setCleaningFormat(false);
    }
  };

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
            <div className="w-8 h-8 rounded-lg bg-amber-500/15 text-amber-700 dark:text-amber-400 flex items-center justify-center">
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
            <div className="text-[15px] font-semibold text-amber-700 dark:text-amber-400 mt-0.5">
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
              <div className="space-y-3">
                {exactDupTargets.length > 0 && (
                  <div className="rounded-lg border border-amber-500/35 bg-amber-500/[0.06] px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-2 text-[12px]">
                    <div className="space-y-1">
                      <div className="font-medium text-foreground">
                        {t("audit.exactCleanupTitle")}
                      </div>
                      <label className="inline-flex items-center gap-1.5 text-[11.5px] text-muted-foreground cursor-pointer select-none">
                        <input
                          type="checkbox"
                          checked={deleteDiskOnBatch}
                          onChange={(e) => setDeleteDiskOnBatch(e.target.checked)}
                          className="h-3.5 w-3.5 accent-[hsl(var(--primary))]"
                        />
                        <span>{t("audit.deleteDiskToggle")}</span>
                      </label>
                    </div>
                    <button
                      type="button"
                      disabled={cleaningFormat}
                      onClick={() => void handleBatchExactClean()}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md bg-destructive text-destructive-foreground font-medium hover:bg-destructive/90 transition-colors disabled:opacity-50"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                      <span>
                        {t("audit.cleanExactDups", {
                          count: exactDupTargets.length,
                          size: formatBytes(exactDupBytes),
                        })}
                      </span>
                    </button>
                  </div>
                )}
                {report!.exactDuplicates.map((group) => (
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
                    {(() => {
                      const sorted = sortExactDupGroup(group.fonts);
                      const keeperId = sorted[0]?.id;
                      return sorted.map((f) => {
                      const isSystem = f.sourceType === "system";
                      const isKeeper = f.id === keeperId;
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
                              {isKeeper && (
                                <span className="rounded bg-emerald-500/15 px-1.5 py-0.5 text-[10.5px] font-medium text-emerald-700 dark:text-emerald-300">
                                  {t("audit.recommendedKeep")}
                                </span>
                              )}
                              <span
                                className={`px-1.5 py-0.5 rounded text-[12px] ${
                                  isSystem
                                    ? "bg-amber-500/15 text-amber-800 dark:text-amber-400"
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
                    });
                    })()}
                  </div>
                </div>
                ))}
              </div>
            )
          ) : tab === "conflicts" ? (
            conflictCount === 0 ? (
              <div className="py-14 flex flex-col items-center justify-center text-muted-foreground">
                <CopyCheck className="w-8 h-8 mb-2 text-emerald-500/70" />
                <div className="text-[12px]">{t("audit.empty")}</div>
              </div>
            ) : (
              <div className="space-y-3">
                {(keepNewestTargets.length > 0 || keepOtfTargets.length > 0 || keepTtfTargets.length > 0 || woff2Targets.length > 0) && (
                  <div className="rounded-lg border border-amber-500/35 bg-amber-500/[0.06] px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-2 text-[12px]">
                    <div className="space-y-1">
                      <div className="font-medium text-foreground">
                        {t("audit.formatCleanupTitle")}
                      </div>
                      <label className="inline-flex items-center gap-1.5 text-[11.5px] text-muted-foreground cursor-pointer select-none">
                        <input
                          type="checkbox"
                          checked={deleteDiskOnBatch}
                          onChange={(e) => setDeleteDiskOnBatch(e.target.checked)}
                          className="h-3.5 w-3.5 accent-[hsl(var(--primary))]"
                        />
                        <span>{t("audit.deleteDiskToggle")}</span>
                      </label>
                    </div>
                    <div className="flex flex-wrap items-center gap-1.5">
                      {keepNewestTargets.length > 0 && (
                        <button
                          type="button"
                          disabled={cleaningFormat}
                          onClick={() => void handleBatchFormatClean("keep_newest")}
                          className="px-2.5 py-1 rounded-md bg-primary text-primary-foreground font-medium hover:bg-primary/90 transition-colors disabled:opacity-50"
                        >
                          {t("audit.keepNewest", {
                            count: keepNewestTargets.length,
                            size: formatBytes(keepNewestBytes),
                          })}
                        </button>
                      )}
                      {keepOtfTargets.length > 0 && (
                        <button
                          type="button"
                          disabled={cleaningFormat}
                          onClick={() => void handleBatchFormatClean("keep_otf")}
                          className="px-2.5 py-1 rounded-md border border-border bg-card hover:bg-accent text-foreground font-medium transition-colors disabled:opacity-50"
                        >
                          {t("audit.keepOtf", { count: keepOtfTargets.length })}
                        </button>
                      )}
                      {keepTtfTargets.length > 0 && (
                        <button
                          type="button"
                          disabled={cleaningFormat}
                          onClick={() => void handleBatchFormatClean("keep_ttf")}
                          className="px-2.5 py-1 rounded-md border border-border bg-card hover:bg-accent text-foreground font-medium transition-colors disabled:opacity-50"
                        >
                          {t("audit.keepTtf", { count: keepTtfTargets.length })}
                        </button>
                      )}
                      {woff2Targets.length > 0 && (
                        <button
                          type="button"
                          disabled={cleaningFormat}
                          onClick={() => void handleBatchFormatClean("drop_woff2")}
                          className="px-2.5 py-1 rounded-md bg-destructive/15 text-destructive hover:bg-destructive/25 font-medium transition-colors disabled:opacity-50"
                        >
                          {t("audit.dropWoff2", { count: woff2Targets.length })}
                        </button>
                      )}
                    </div>
                  </div>
                )}
                {report!.nameConflicts.map((group) => (
                <div
                  key={group.key}
                  className="rounded-lg border border-border bg-card/60 overflow-hidden"
                >
                  <div className="px-3.5 py-2 bg-surface/60 border-b border-border/70 flex items-center justify-between text-[12px]">
                    <span className="font-mono font-medium text-amber-700 dark:text-amber-400">
                      {group.label}
                    </span>
                    <span className="text-muted-foreground">
                      {group.fonts.length} files
                    </span>
                  </div>
                  <div className="divide-y divide-border/50">
                    {(() => {
                      const sorted = sortConflictGroupKeepNewest(group.fonts);
                      const keeperId = sorted[0]?.id;
                      return sorted.map((f) => {
                        const isKeeper = f.id === keeperId;
                        return (
                      <div
                        key={f.id}
                        className="px-3.5 py-2 flex items-center justify-between gap-3 text-[12px]"
                      >
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-2">
                            <span className="font-medium text-foreground">
                              {f.displayName}
                            </span>
                            {isKeeper && (
                              <span className="rounded bg-emerald-500/15 px-1.5 py-0.5 text-[10.5px] font-medium text-emerald-700 dark:text-emerald-300">
                                {t("audit.recommendedKeep")}
                              </span>
                            )}
                            <span className="rounded bg-muted px-1.5 py-0.5 font-mono text-[10.5px] font-medium uppercase text-foreground/80">
                              {f.fileExt}
                            </span>
                            <span className="text-[12px] text-muted-foreground">
                              {f.version ? `${f.version} · ` : ""}
                              {formatBytes(f.fileSize)}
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
                          {f.sourceType !== "system" && !f.isInstalled && (
                            <button
                              type="button"
                              disabled={busyId === f.id}
                              onClick={() => handleRemove(f, true)}
                              className="inline-flex items-center gap-1 px-2 py-1 rounded bg-destructive/15 text-destructive hover:bg-destructive/25 text-[12px] font-medium"
                            >
                              <Trash2 className="w-3 h-3" />
                              {t("audit.deleteFile")}
                            </button>
                          )}
                        </div>
                      </div>
                        );
                      });
                    })()}
                  </div>
                </div>
                ))}
              </div>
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
                      <AlertTriangle className="w-3.5 h-3.5 text-amber-700 dark:text-amber-400 shrink-0 mt-0.5" />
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
