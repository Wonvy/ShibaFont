import React, { useCallback, useEffect, useMemo, useState } from "react";
import {
  AlertTriangle,
  ArrowLeft,
  ArrowRight,
  Calendar,
  CheckCircle2,
  FolderInput,
  FolderOpen,
  HardDrive,
  History,
  Info,
  Loader2,
  Lock,
  RefreshCw,
  RotateCcw,
  Search,
  ShieldCheck,
  Sparkles,
  X,
} from "lucide-react";
import type {
  FontMigrationBatchSummary,
  FontMigrationReport,
  FontMigrationScanReport,
  MigratableFontItem,
  MigrationRiskLevel,
  MigrationTargetValidation,
  TaskProgressEvent,
} from "../types";
import {
  executeFontMigration,
  listFontMigrationBatches,
  pickMigrationTargetFolder,
  processPendingFontCleanups,
  revealInExplorer,
  rollbackFontMigrationBatch,
  scanMigratableCDriveFonts,
  validateMigrationTargetDir,
} from "../lib/tauri";
import { useI18n } from "../lib/i18n";
import { cn } from "../lib/utils";
import { Button } from "./ui/button";

interface FontMigrationDialogProps {
  open: boolean;
  onClose: () => void;
  onLibraryChanged: () => void;
  taskProgress?: TaskProgressEvent | null;
  cancellingTask?: boolean;
  onCancelTask?: () => void;
  onToast?: (msg: string, isError?: boolean) => void;
}

type DialogTab = "wizard" | "history";
type WizardStep = "select" | "config" | "running" | "result";
type SortBy = "size" | "date" | "name";

function formatBytes(bytes: number): string {
  const safe = Math.max(0, bytes || 0);
  if (safe < 1024) return `${safe} B`;
  if (safe < 1024 * 1024) return `${(safe / 1024).toFixed(1)} KB`;
  if (safe < 1024 * 1024 * 1024) return `${(safe / (1024 * 1024)).toFixed(2)} MB`;
  return `${(safe / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

function formatDateTime(unixSec: number): string {
  if (!unixSec) return "";
  try {
    return new Date(unixSec * 1000).toLocaleString();
  } catch {
    return String(unixSec);
  }
}

export const FontMigrationDialog: React.FC<FontMigrationDialogProps> = ({
  open,
  onClose,
  onLibraryChanged,
  taskProgress,
  cancellingTask = false,
  onCancelTask,
  onToast,
}) => {
  const { t } = useI18n();

  const [tab, setTab] = useState<DialogTab>("wizard");
  const [step, setStep] = useState<WizardStep>("select");
  const [loading, setLoading] = useState(false);
  const [scanReport, setScanReport] = useState<FontMigrationScanReport | null>(null);
  const [batches, setBatches] = useState<FontMigrationBatchSummary[]>([]);
  const [loadingHistory, setLoadingHistory] = useState(false);

  // Step 1 selection & filters
  const [riskTab, setRiskTab] = useState<MigrationRiskLevel>("recommended");
  const [searchQuery, setSearchQuery] = useState("");
  const [dateFilter, setDateFilter] = useState<string>("all");
  const [sortBy, setSortBy] = useState<SortBy>("size");
  const [selectedPaths, setSelectedPaths] = useState<Set<string>>(new Set());

  // Step 2 config
  const [targetDir, setTargetDir] = useState("");
  const [mode, setMode] = useState<"shortcut" | "library_only">("shortcut");
  const [folderLayout, setFolderLayout] = useState<"flat" | "by_source">("flat");
  const [addWatchedFolder, setAddWatchedFolder] = useState(true);
  const [allowSystemDrive, setAllowSystemDrive] = useState(false);
  const [verifyHash, setVerifyHash] = useState(false);
  const [validation, setValidation] = useState<MigrationTargetValidation | null>(null);
  const [validatingTarget, setValidatingTarget] = useState(false);

  // Step 3/4 execution & cleanup/rollback
  const [resultReport, setResultReport] = useState<FontMigrationReport | null>(null);
  const [cleaningPending, setCleaningPending] = useState(false);
  const [rollingBackId, setRollingBackId] = useState<string | null>(null);

  const loadScan = useCallback(async () => {
    setLoading(true);
    try {
      const report = await scanMigratableCDriveFonts();
      setScanReport(report);
      if (report.defaultTargetDir) {
        setTargetDir((prev) => (prev.trim() ? prev : report.defaultTargetDir));
      }
      const defaults = new Set<string>();
      for (const item of report.items) {
        if (item.defaultSelected) {
          defaults.add(item.filePath);
        }
      }
      setSelectedPaths(defaults);
      if (report.recommendedCount === 0 && report.cautionCount > 0) {
        setRiskTab("caution");
      } else {
        setRiskTab("recommended");
      }
    } catch (err) {
      onToast?.(String(err), true);
    } finally {
      setLoading(false);
    }
  }, [onToast]);

  const loadHistory = useCallback(async () => {
    setLoadingHistory(true);
    try {
      const list = await listFontMigrationBatches();
      setBatches(list);
    } catch (err) {
      onToast?.(String(err), true);
    } finally {
      setLoadingHistory(false);
    }
  }, [onToast]);

  useEffect(() => {
    if (open) {
      setTab("wizard");
      setStep("select");
      setResultReport(null);
      setSearchQuery("");
      setDateFilter("all");
      void loadScan();
      void loadHistory();
    }
  }, [open, loadScan, loadHistory]);

  const selectedItems = useMemo(() => {
    if (!scanReport) return [] as MigratableFontItem[];
    return scanReport.items.filter(
      (it) => it.riskLevel !== "protected" && selectedPaths.has(it.filePath)
    );
  }, [scanReport, selectedPaths]);

  const selectedBytes = useMemo(
    () => selectedItems.reduce((sum, it) => sum + (it.fileSize || 0), 0),
    [selectedItems]
  );

  const selectedSystemCount = useMemo(
    () => selectedItems.filter((it) => it.requiresUac).length,
    [selectedItems]
  );

  // Validate target dir whenever config inputs change on step 2
  useEffect(() => {
    if (!open || step !== "config") return;
    let cancelled = false;
    setValidatingTarget(true);
    const timer = window.setTimeout(() => {
      void validateMigrationTargetDir(targetDir, selectedBytes, allowSystemDrive)
        .then((res) => {
          if (!cancelled) setValidation(res);
        })
        .catch((err) => {
          if (!cancelled) {
            setValidation({
              ok: false,
              normalizedPath: targetDir,
              driveType: "unknown",
              isSystemDrive: false,
              isCloudSyncDir: false,
              freeBytes: 0,
              requiredBytes: selectedBytes,
              warnings: [],
              errors: [String(err)],
            });
          }
        })
        .finally(() => {
          if (!cancelled) setValidatingTarget(false);
        });
    }, 150);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [open, step, targetDir, selectedBytes, allowSystemDrive]);

  const dateBuckets = useMemo(() => {
    if (!scanReport) return [] as Array<{ date: string; count: number }>;
    const counts = new Map<string, number>();
    for (const item of scanReport.items) {
      if (item.riskLevel !== riskTab) continue;
      if (!item.createdDate) continue;
      counts.set(item.createdDate, (counts.get(item.createdDate) || 0) + 1);
    }
    return Array.from(counts.entries())
      .map(([date, count]) => ({ date, count }))
      .sort((a, b) => b.date.localeCompare(a.date));
  }, [scanReport, riskTab]);

  useEffect(() => {
    setDateFilter("all");
  }, [riskTab]);

  const visibleItems = useMemo(() => {
    if (!scanReport) return [] as MigratableFontItem[];
    const q = searchQuery.trim().toLowerCase();
    const list = scanReport.items.filter((item) => {
      if (item.riskLevel !== riskTab) return false;
      if (dateFilter !== "all" && item.createdDate !== dateFilter) return false;
      if (!q) return true;
      return (
        item.displayName.toLowerCase().includes(q) ||
        item.familyEn.toLowerCase().includes(q) ||
        item.fileName.toLowerCase().includes(q) ||
        item.createdDate.toLowerCase().includes(q) ||
        item.owner.toLowerCase().includes(q)
      );
    });
    const sorted = [...list];
    sorted.sort((a, b) => {
      if (sortBy === "date") {
        return (
          (b.createdAt || 0) - (a.createdAt || 0) ||
          b.fileSize - a.fileSize ||
          a.displayName.localeCompare(b.displayName)
        );
      }
      if (sortBy === "name") {
        return a.displayName.localeCompare(b.displayName);
      }
      return b.fileSize - a.fileSize || a.displayName.localeCompare(b.displayName);
    });
    return sorted;
  }, [scanReport, riskTab, dateFilter, searchQuery, sortBy]);

  if (!open) return null;

  const toggleItem = (item: MigratableFontItem) => {
    if (item.riskLevel === "protected") return;
    setSelectedPaths((prev) => {
      const next = new Set(prev);
      if (next.has(item.filePath)) next.delete(item.filePath);
      else next.add(item.filePath);
      return next;
    });
  };

  const selectAllVisible = () => {
    if (riskTab === "protected") return;
    setSelectedPaths((prev) => {
      const next = new Set(prev);
      for (const it of visibleItems) {
        if (it.riskLevel !== "protected") next.add(it.filePath);
      }
      return next;
    });
  };

  const deselectAllVisible = () => {
    if (riskTab === "protected") return;
    setSelectedPaths((prev) => {
      const next = new Set(prev);
      for (const it of visibleItems) {
        next.delete(it.filePath);
      }
      return next;
    });
  };

  const selectRecommendedOnly = () => {
    if (!scanReport) return;
    const next = new Set<string>();
    for (const it of scanReport.items) {
      if (it.riskLevel === "recommended") next.add(it.filePath);
    }
    setSelectedPaths(next);
  };

  const handleBrowseTarget = async () => {
    const picked = await pickMigrationTargetFolder(targetDir || scanReport?.defaultTargetDir);
    if (picked) {
      setTargetDir(picked);
    }
  };

  const handleStartMigration = async () => {
    if (selectedItems.length === 0 || !validation?.ok) return;
    setStep("running");
    setResultReport(null);
    try {
      const report = await executeFontMigration({
        sourcePaths: selectedItems.map((it) => it.filePath),
        targetDir: validation.normalizedPath || targetDir,
        mode,
        folderLayout,
        addWatchedFolder,
        allowSystemDrive,
        verifyHash,
      });
      setResultReport(report);
      setStep("result");
      onLibraryChanged();
      void loadHistory();
      if (report.errors.length > 0 && report.migratedCount === 0) {
        onToast?.(report.errors[0], true);
      }
    } catch (err) {
      onToast?.(String(err), true);
      setStep("config");
    }
  };

  const handleProcessPendingCleanups = async () => {
    setCleaningPending(true);
    try {
      const res = await processPendingFontCleanups();
      onToast?.(
        t("migration.cleanupDone", {
          cleaned: res.cleaned,
          size: formatBytes(res.freedBytes),
          remaining: res.remaining,
        })
      );
      await loadScan();
    } catch (err) {
      onToast?.(String(err), true);
    } finally {
      setCleaningPending(false);
    }
  };

  const handleRollback = async (batch: FontMigrationBatchSummary) => {
    const confirmed = window.confirm(
      t("migration.rollbackConfirm", { count: batch.migratedCount })
    );
    if (!confirmed) return;
    setRollingBackId(batch.id);
    try {
      const res = await rollbackFontMigrationBatch(batch.id);
      onToast?.(
        t("migration.rollbackDone", {
          restored: res.restoredCount,
          failed: res.failedCount,
          skipped: res.skippedCount,
        }),
        res.failedCount > 0
      );
      onLibraryChanged();
      await Promise.all([loadHistory(), loadScan()]);
    } catch (err) {
      onToast?.(String(err), true);
    } finally {
      setRollingBackId(null);
    }
  };

  const activeMigrateProgress =
    taskProgress && taskProgress.kind === "migrate" && !taskProgress.done ? taskProgress : null;

  const reasonLabel = (reason: string) => {
    const key = `migration.reason.${reason}`;
    const translated = t(key);
    return translated === key ? reason : translated;
  };

  const isBusy = step === "running" || rollingBackId !== null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4 backdrop-blur-[2px]"
      onClick={() => {
        if (!isBusy) onClose();
      }}
    >
      <div
        className="flex h-[84vh] max-h-[760px] w-full max-w-4xl flex-col overflow-hidden rounded-xl border border-border bg-popover text-popover-foreground shadow-popover-soft"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="flex items-center justify-between border-b border-border bg-surface px-5 py-3.5">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-primary/15 text-primary">
              <HardDrive className="h-4 w-4" />
            </div>
            <div className="min-w-0">
              <h2 className="text-sm font-semibold text-foreground">{t("migration.title")}</h2>
              <p className="truncate text-[12px] text-muted-foreground">
                {t("migration.subtitle")}
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <div className="inline-flex rounded-lg border border-border bg-background/70 p-0.5 text-xs">
              <button
                type="button"
                disabled={isBusy}
                onClick={() => setTab("wizard")}
                className={cn(
                  "inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 transition-colors",
                  tab === "wizard"
                    ? "bg-primary/15 font-medium text-foreground"
                    : "text-muted-foreground hover:text-foreground"
                )}
              >
                <FolderInput className="h-3.5 w-3.5" />
                <span>{t("migration.tabScan")}</span>
              </button>
              <button
                type="button"
                disabled={isBusy}
                onClick={() => {
                  setTab("history");
                  void loadHistory();
                }}
                className={cn(
                  "inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 transition-colors",
                  tab === "history"
                    ? "bg-primary/15 font-medium text-foreground"
                    : "text-muted-foreground hover:text-foreground"
                )}
              >
                <History className="h-3.5 w-3.5" />
                <span>{t("migration.tabHistory")}</span>
                {batches.length > 0 && (
                  <span className="rounded-full bg-muted px-1.5 py-0.2 text-[11px] font-mono">
                    {batches.length}
                  </span>
                )}
              </button>
            </div>

            {tab === "wizard" && step === "select" && (
              <Button
                size="icon-sm"
                variant="ghost"
                disabled={loading}
                onClick={() => void loadScan()}
                title={t("audit.refresh")}
              >
                <RefreshCw className={cn("h-3.5 w-3.5", loading && "animate-spin")} />
              </Button>
            )}
            <Button
              size="icon-sm"
              variant="ghost"
              disabled={isBusy}
              onClick={onClose}
              title={t("common.close")}
            >
              <X className="h-4 w-4" />
            </Button>
          </div>
        </div>

        {/* Pending cleanup notice banner */}
        {scanReport && scanReport.pendingCleanupCount > 0 && tab === "wizard" && step !== "running" && (
          <div className="flex items-center justify-between gap-3 border-b border-amber-500/25 bg-amber-500/10 px-5 py-2 text-xs text-amber-600 dark:text-amber-300">
            <div className="flex items-center gap-2">
              <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
              <span>{t("migration.pendingBanner", { count: scanReport.pendingCleanupCount })}</span>
            </div>
            <Button
              size="sm"
              variant="outline"
              disabled={cleaningPending}
              onClick={() => void handleProcessPendingCleanups()}
              className="h-6 text-[11.5px]"
            >
              {cleaningPending && <Loader2 className="h-3 w-3 animate-spin" />}
              <span>{t("migration.cleanupNow", { count: scanReport.pendingCleanupCount })}</span>
            </Button>
          </div>
        )}

        {/* Main Content */}
        {tab === "history" ? (
          <div className="flex-1 overflow-y-auto p-5 space-y-2.5">
            {loadingHistory ? (
              <div className="flex h-48 items-center justify-center gap-2 text-xs text-muted-foreground">
                <Loader2 className="h-4 w-4 animate-spin text-primary" />
                <span>Loading...</span>
              </div>
            ) : batches.length === 0 ? (
              <div className="flex h-56 flex-col items-center justify-center gap-2 text-center text-xs text-muted-foreground">
                <History className="h-7 w-7 opacity-40" />
                <p className="max-w-sm leading-relaxed">{t("migration.historyEmpty")}</p>
              </div>
            ) : (
              batches.map((b) => (
                <div
                  key={b.id}
                  className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-border bg-card px-4 py-3 text-xs"
                >
                  <div className="min-w-0 space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span
                        className={cn(
                          "rounded-full px-2 py-0.5 text-[11px] font-medium",
                          b.rolledBack
                            ? "bg-muted text-muted-foreground"
                            : "bg-emerald-500/15 text-emerald-600 dark:text-emerald-400"
                        )}
                      >
                        {b.rolledBack ? t("migration.historyRolledBack") : t("migration.historyActive")}
                      </span>
                      <span className="rounded bg-primary/10 px-1.5 py-0.5 text-[11px] text-primary">
                        {b.mode === "library_only"
                          ? t("migration.modeLibraryOnly")
                          : t("migration.modeShortcut")}
                      </span>
                      <span className="font-medium text-foreground">
                        {b.migratedCount} / {b.totalCount} · {formatBytes(b.totalBytes)}
                      </span>
                      <span className="text-[11.5px] text-muted-foreground">
                        {formatDateTime(b.createdAt)}
                      </span>
                    </div>
                    <div className="truncate font-mono text-[11.5px] text-muted-foreground">
                      {b.targetDir}
                    </div>
                  </div>

                  <div className="flex items-center gap-2 shrink-0">
                    <Button
                      size="sm"
                      variant="ghost"
                      onClick={() => void revealInExplorer(b.targetDir)}
                      title={t("migration.openTargetDir")}
                    >
                      <FolderOpen className="h-3.5 w-3.5" />
                    </Button>
                    {!b.rolledBack && b.migratedCount > 0 && (
                      <Button
                        size="sm"
                        variant="outline"
                        disabled={rollingBackId !== null}
                        onClick={() => void handleRollback(b)}
                      >
                        {rollingBackId === b.id ? (
                          <Loader2 className="h-3.5 w-3.5 animate-spin" />
                        ) : (
                          <RotateCcw className="h-3.5 w-3.5" />
                        )}
                        <span>{t("migration.rollbackBtn")}</span>
                      </Button>
                    )}
                  </div>
                </div>
              ))
            )}
          </div>
        ) : loading ? (
          <div className="flex flex-1 flex-col items-center justify-center gap-3 p-8 text-center">
            <Loader2 className="h-6 w-6 animate-spin text-primary" />
            <p className="text-xs text-muted-foreground">{t("migration.scanning")}</p>
          </div>
        ) : !scanReport?.supported ? (
          <div className="flex flex-1 flex-col items-center justify-center gap-2 p-8 text-center text-xs text-muted-foreground">
            <Info className="h-6 w-6 opacity-50" />
            <p>{t("migration.unsupported")}</p>
          </div>
        ) : step === "select" ? (
          <>
            {/* Summary Cards */}
            <div className="grid grid-cols-4 gap-2.5 border-b border-border bg-surface/40 px-5 py-3">
              <button
                type="button"
                onClick={() => setRiskTab("recommended")}
                className={cn(
                  "rounded-lg border px-3 py-2 text-left transition-colors",
                  riskTab === "recommended"
                    ? "border-emerald-500/50 bg-emerald-500/10"
                    : "border-border bg-card hover:bg-surface-elevated"
                )}
              >
                <div className="text-[11px] text-emerald-600 dark:text-emerald-400 font-medium">
                  {t("migration.summaryRecommended")}
                </div>
                <div className="mt-0.5 text-sm font-semibold tabular-nums text-foreground">
                  {scanReport.recommendedCount}
                  <span className="ml-1.5 text-[11.5px] font-normal text-muted-foreground">
                    {formatBytes(scanReport.recommendedBytes)}
                  </span>
                </div>
              </button>

              <button
                type="button"
                onClick={() => setRiskTab("caution")}
                className={cn(
                  "rounded-lg border px-3 py-2 text-left transition-colors",
                  riskTab === "caution"
                    ? "border-amber-500/50 bg-amber-500/10"
                    : "border-border bg-card hover:bg-surface-elevated"
                )}
              >
                <div className="text-[11px] text-amber-600 dark:text-amber-400 font-medium">
                  {t("migration.summaryCaution")}
                </div>
                <div className="mt-0.5 text-sm font-semibold tabular-nums text-foreground">
                  {scanReport.cautionCount}
                  <span className="ml-1.5 text-[11.5px] font-normal text-muted-foreground">
                    {formatBytes(scanReport.cautionBytes)}
                  </span>
                </div>
              </button>

              <button
                type="button"
                onClick={() => setRiskTab("protected")}
                className={cn(
                  "rounded-lg border px-3 py-2 text-left transition-colors",
                  riskTab === "protected"
                    ? "border-primary/40 bg-primary/10"
                    : "border-border bg-card hover:bg-surface-elevated"
                )}
              >
                <div className="flex items-center gap-1 text-[11px] text-muted-foreground font-medium">
                  <Lock className="h-3 w-3" />
                  <span>{t("migration.summaryProtected")}</span>
                </div>
                <div className="mt-0.5 text-sm font-semibold tabular-nums text-foreground">
                  {scanReport.protectedCount}
                  <span className="ml-1.5 text-[11.5px] font-normal text-muted-foreground">
                    {formatBytes(scanReport.protectedBytes)}
                  </span>
                </div>
              </button>

              <div className="rounded-lg border border-border bg-card px-3 py-2 text-left">
                <div className="flex items-center gap-1 text-[11px] text-muted-foreground font-medium">
                  <ShieldCheck className="h-3 w-3 text-primary" />
                  <span>{t("migration.summaryExistingShortcuts")}</span>
                </div>
                <div className="mt-0.5 text-sm font-semibold tabular-nums text-foreground">
                  {scanReport.existingShortcutCount}
                </div>
              </div>
            </div>

            {/* Filter & Batch Toolbar */}
            <div className="flex flex-wrap items-center gap-2 border-b border-border px-5 py-2.5 text-xs">
              <div className="relative flex-1 min-w-[180px]">
                <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" />
                <input
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder={t("migration.searchPlaceholder")}
                  className="h-7 w-full rounded-md border border-border bg-background pl-8 pr-2.5 text-xs text-foreground placeholder:text-muted-foreground focus:border-primary focus:outline-none"
                />
              </div>

              {dateBuckets.length > 0 && (
                <div className="flex items-center gap-1">
                  <Calendar className="h-3.5 w-3.5 text-muted-foreground" />
                  <select
                    value={dateFilter}
                    onChange={(e) => setDateFilter(e.target.value)}
                    className="h-7 rounded-md border border-border bg-background px-2 text-xs text-foreground focus:border-primary focus:outline-none"
                  >
                    <option value="all">{t("migration.dateFilterAll")}</option>
                    {dateBuckets.map((b) => (
                      <option key={b.date} value={b.date}>
                        {b.date} ({b.count})
                      </option>
                    ))}
                  </select>
                </div>
              )}

              <select
                value={sortBy}
                onChange={(e) => setSortBy(e.target.value as SortBy)}
                className="h-7 rounded-md border border-border bg-background px-2 text-xs text-foreground focus:border-primary focus:outline-none"
              >
                <option value="size">{t("migration.sortSize")}</option>
                <option value="date">{t("migration.sortDate")}</option>
                <option value="name">{t("migration.sortName")}</option>
              </select>

              {riskTab !== "protected" && (
                <div className="flex items-center gap-1">
                  <Button size="sm" variant="ghost" className="h-7 px-2 text-[11.5px]" onClick={selectAllVisible}>
                    {t("migration.selectVisible")}
                  </Button>
                  <Button size="sm" variant="ghost" className="h-7 px-2 text-[11.5px]" onClick={deselectAllVisible}>
                    {t("migration.deselectVisible")}
                  </Button>
                  <Button size="sm" variant="ghost" className="h-7 px-2 text-[11.5px]" onClick={selectRecommendedOnly}>
                    {t("migration.selectRecommended")}
                  </Button>
                </div>
              )}
            </div>

            {/* Contextual Safety Banner */}
            {riskTab === "caution" && (
              <div className="flex items-start gap-2 border-b border-amber-500/20 bg-amber-500/8 px-5 py-2 text-[11.5px] leading-relaxed text-amber-700 dark:text-amber-300">
                <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                <span>{t("migration.cautionBanner")}</span>
              </div>
            )}
            {riskTab === "protected" && (
              <div className="flex items-start gap-2 border-b border-border bg-muted/40 px-5 py-2 text-[11.5px] leading-relaxed text-muted-foreground">
                <Lock className="mt-0.5 h-3.5 w-3.5 shrink-0 text-primary" />
                <span>{t("migration.protectedBanner")}</span>
              </div>
            )}

            {/* Font List */}
            <div className="flex-1 overflow-y-auto divide-y divide-border/50 px-5">
              {visibleItems.length === 0 ? (
                <div className="flex h-44 items-center justify-center text-xs text-muted-foreground">
                  {t("migration.emptyList")}
                </div>
              ) : (
                visibleItems.map((item) => {
                  const locked = item.riskLevel === "protected";
                  const checked = !locked && selectedPaths.has(item.filePath);
                  return (
                    <div
                      key={item.filePath}
                      onClick={() => toggleItem(item)}
                      className={cn(
                        "flex items-center gap-3 py-2 text-xs transition-colors",
                        locked ? "opacity-75" : "cursor-pointer hover:bg-accent/35"
                      )}
                    >
                      <div className="flex h-5 w-5 shrink-0 items-center justify-center">
                        {locked ? (
                          <Lock className="h-3.5 w-3.5 text-muted-foreground" />
                        ) : (
                          <input
                            type="checkbox"
                            checked={checked}
                            onChange={() => {}}
                            className="h-3.5 w-3.5 accent-[hsl(var(--primary))]"
                          />
                        )}
                      </div>

                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-1.5">
                          <span className="truncate font-medium text-foreground">
                            {item.displayName}
                          </span>
                          <span className="shrink-0 rounded bg-muted px-1.5 py-0.2 font-mono text-[10.5px] uppercase text-muted-foreground">
                            {item.fileExt}
                          </span>
                          <span
                            className={cn(
                              "shrink-0 rounded px-1.5 py-0.2 text-[10.5px]",
                              item.sourceScope === "user_fonts"
                                ? "bg-emerald-500/12 text-emerald-600 dark:text-emerald-400"
                                : "bg-primary/10 text-primary"
                            )}
                          >
                            {item.sourceScope === "user_fonts"
                              ? t("migration.scopeUser")
                              : t("migration.scopeSystem")}
                          </span>
                          {item.isOrphan && (
                            <span className="shrink-0 rounded bg-amber-500/12 px-1.5 py-0.2 text-[10.5px] text-amber-600 dark:text-amber-400">
                              {t("migration.orphanBadge")}
                            </span>
                          )}
                        </div>
                        <div className="mt-0.5 flex flex-wrap items-center gap-x-2.5 gap-y-0.5 text-[11px] text-muted-foreground">
                          <span className="truncate font-mono max-w-[240px]" title={item.filePath}>
                            {item.fileName}
                          </span>
                          <span title={item.owner}>{reasonLabel(item.riskReason)}</span>
                          {item.createdDate && (
                            <span className="font-mono opacity-80">{item.createdDate}</span>
                          )}
                        </div>
                      </div>

                      <div className="flex items-center gap-2 shrink-0">
                        <span className="font-mono text-[11.5px] tabular-nums text-muted-foreground">
                          {formatBytes(item.fileSize)}
                        </span>
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            void revealInExplorer(item.filePath);
                          }}
                          title={item.filePath}
                          className="rounded p-1 text-muted-foreground hover:bg-accent hover:text-foreground"
                        >
                          <FolderOpen className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    </div>
                  );
                })
              )}
            </div>

            {/* Footer Bar */}
            <div className="flex items-center justify-between border-t border-border bg-surface px-5 py-3">
              <div className="text-xs text-muted-foreground">
                {t("migration.selectedSummary", {
                  count: selectedItems.length,
                  size: formatBytes(selectedBytes),
                })}
              </div>
              <div className="flex items-center gap-2">
                <Button size="sm" variant="ghost" onClick={onClose}>
                  {t("common.cancel")}
                </Button>
                <Button
                  size="sm"
                  disabled={selectedItems.length === 0}
                  onClick={() => setStep("config")}
                >
                  <span>{t("migration.nextConfig")}</span>
                  <ArrowRight className="h-3.5 w-3.5" />
                </Button>
              </div>
            </div>
          </>
        ) : step === "config" ? (
          <>
            <div className="flex-1 overflow-y-auto p-5 space-y-4 text-xs">
              {/* Target Folder Picker */}
              <div className="rounded-lg border border-border bg-card p-4 space-y-3">
                <div className="font-medium text-foreground">{t("migration.targetDirLabel")}</div>
                <div className="flex items-center gap-2">
                  <input
                    value={targetDir}
                    onChange={(e) => setTargetDir(e.target.value)}
                    placeholder="D:\Fonts"
                    className="h-8 flex-1 rounded-md border border-border bg-background px-3 font-mono text-xs text-foreground focus:border-primary focus:outline-none"
                  />
                  <Button size="sm" variant="secondary" onClick={() => void handleBrowseTarget()}>
                    <FolderOpen className="h-3.5 w-3.5" />
                    <span>{t("migration.targetDirBrowse")}</span>
                  </Button>
                </div>

                {scanReport.availableDrives.length > 0 && (
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="text-[11.5px] text-muted-foreground">
                      {t("migration.quickDrive")}
                    </span>
                    {scanReport.availableDrives.map((d) => {
                      const active =
                        targetDir.trim().toLowerCase() === d.suggestedPath.toLowerCase();
                      return (
                        <button
                          key={d.driveLetter}
                          type="button"
                          onClick={() => setTargetDir(d.suggestedPath)}
                          className={cn(
                            "rounded-md border px-2 py-1 text-[11.5px] transition-colors",
                            active
                              ? "border-primary bg-primary/15 font-medium text-foreground"
                              : "border-border bg-background text-muted-foreground hover:text-foreground"
                          )}
                        >
                          <span className="font-mono">{d.suggestedPath}</span>
                          <span className="ml-1.5 opacity-75">
                            ({t("migration.freeSpace", { size: formatBytes(d.freeBytes) })})
                          </span>
                        </button>
                      );
                    })}
                  </div>
                )}

                {validation?.isSystemDrive && (
                  <label className="flex items-center gap-2 text-[11.5px] text-muted-foreground cursor-pointer select-none">
                    <input
                      type="checkbox"
                      checked={allowSystemDrive}
                      onChange={(e) => setAllowSystemDrive(e.target.checked)}
                      className="h-3.5 w-3.5 accent-[hsl(var(--primary))]"
                    />
                    <span>{t("migration.allowSystemDrive")}</span>
                  </label>
                )}

                {/* Validation feedback */}
                {validatingTarget ? (
                  <div className="flex items-center gap-1.5 text-[11.5px] text-muted-foreground">
                    <Loader2 className="h-3 w-3 animate-spin" />
                    <span>...</span>
                  </div>
                ) : validation ? (
                  <div className="space-y-1.5">
                    {validation.errors.map((err, i) => (
                      <div
                        key={i}
                        className="flex items-start gap-1.5 rounded-md bg-destructive/10 px-2.5 py-1.5 text-[11.5px] text-destructive"
                      >
                        <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                        <span>{err}</span>
                      </div>
                    ))}
                    {validation.warnings.map((w, i) => (
                      <div
                        key={i}
                        className="flex items-start gap-1.5 rounded-md bg-amber-500/10 px-2.5 py-1.5 text-[11.5px] text-amber-600 dark:text-amber-300"
                      >
                        <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                        <span>{w}</span>
                      </div>
                    ))}
                    {validation.ok && (
                      <div className="flex items-center gap-1.5 text-[11.5px] text-emerald-600 dark:text-emerald-400">
                        <CheckCircle2 className="h-3.5 w-3.5 shrink-0" />
                        <span className="font-mono">{validation.normalizedPath}</span>
                        <span>
                          · {t("migration.freeSpace", { size: formatBytes(validation.freeBytes) })}
                        </span>
                      </div>
                    )}
                  </div>
                ) : null}
              </div>

              {/* Post-migration Mode */}
              <div className="rounded-lg border border-border bg-card p-4 space-y-2.5">
                <div className="font-medium text-foreground">{t("migration.modeLabel")}</div>
                <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                  <button
                    type="button"
                    onClick={() => setMode("shortcut")}
                    className={cn(
                      "rounded-lg border p-3 text-left transition-colors",
                      mode === "shortcut"
                        ? "border-primary bg-primary/10"
                        : "border-border bg-background hover:bg-surface-elevated"
                    )}
                  >
                    <div className="flex items-center gap-1.5 font-medium text-foreground">
                      <Sparkles className="h-3.5 w-3.5 text-primary" />
                      <span>{t("migration.modeShortcut")}</span>
                    </div>
                    <p className="mt-1 text-[11.5px] leading-relaxed text-muted-foreground">
                      {t("migration.modeShortcutDesc")}
                    </p>
                  </button>

                  <button
                    type="button"
                    onClick={() => setMode("library_only")}
                    className={cn(
                      "rounded-lg border p-3 text-left transition-colors",
                      mode === "library_only"
                        ? "border-primary bg-primary/10"
                        : "border-border bg-background hover:bg-surface-elevated"
                    )}
                  >
                    <div className="font-medium text-foreground">
                      {t("migration.modeLibraryOnly")}
                    </div>
                    <p className="mt-1 text-[11.5px] leading-relaxed text-muted-foreground">
                      {t("migration.modeLibraryOnlyDesc")}
                    </p>
                  </button>
                </div>
              </div>

              {/* Layout & Watched Folder Options */}
              <div className="rounded-lg border border-border bg-card p-4 space-y-3">
                <div className="font-medium text-foreground">{t("migration.layoutLabel")}</div>
                <div className="flex flex-wrap gap-4">
                  <label className="flex items-center gap-2 cursor-pointer select-none">
                    <input
                      type="radio"
                      name="folderLayout"
                      checked={folderLayout === "flat"}
                      onChange={() => setFolderLayout("flat")}
                      className="accent-[hsl(var(--primary))]"
                    />
                    <span className="text-foreground">{t("migration.layoutFlat")}</span>
                  </label>
                  <label className="flex items-center gap-2 cursor-pointer select-none">
                    <input
                      type="radio"
                      name="folderLayout"
                      checked={folderLayout === "by_source"}
                      onChange={() => setFolderLayout("by_source")}
                      className="accent-[hsl(var(--primary))]"
                    />
                    <span className="text-foreground">{t("migration.layoutBySource")}</span>
                  </label>
                </div>

                <label className="flex items-center gap-2 border-t border-border/60 pt-2.5 cursor-pointer select-none">
                  <input
                    type="checkbox"
                    checked={addWatchedFolder}
                    onChange={(e) => setAddWatchedFolder(e.target.checked)}
                    className="h-3.5 w-3.5 accent-[hsl(var(--primary))]"
                  />
                  <span className="text-foreground">{t("migration.addWatchedFolder")}</span>
                </label>

                <label className="flex items-start gap-2 border-t border-border/60 pt-2.5 cursor-pointer select-none">
                  <input
                    type="checkbox"
                    checked={verifyHash}
                    onChange={(e) => setVerifyHash(e.target.checked)}
                    className="mt-0.5 h-3.5 w-3.5 accent-[hsl(var(--primary))]"
                  />
                  <div className="space-y-0.5">
                    <div className="text-foreground">{t("migration.verifyHash")}</div>
                    <div className="text-[11px] leading-relaxed text-muted-foreground">
                      {t("migration.verifyHashDesc")}
                    </div>
                  </div>
                </label>
              </div>

              {/* UAC Expectation Info */}
              <div
                className={cn(
                  "flex items-start gap-2 rounded-lg border px-3.5 py-2.5 text-[11.5px] leading-relaxed",
                  selectedSystemCount > 0
                    ? "border-primary/30 bg-primary/8 text-foreground"
                    : "border-emerald-500/30 bg-emerald-500/8 text-emerald-700 dark:text-emerald-300"
                )}
              >
                <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0 text-primary" />
                <span>
                  {selectedSystemCount > 0
                    ? t("migration.uacHint", { count: selectedSystemCount })
                    : t("migration.noUacHint")}
                </span>
              </div>
            </div>

            <div className="flex items-center justify-between border-t border-border bg-surface px-5 py-3">
              <Button size="sm" variant="ghost" onClick={() => setStep("select")}>
                <ArrowLeft className="h-3.5 w-3.5" />
                <span>{t("migration.backToSelect")}</span>
              </Button>
              <div className="flex items-center gap-3">
                <span className="text-xs text-muted-foreground">
                  {t("migration.selectedSummary", {
                    count: selectedItems.length,
                    size: formatBytes(selectedBytes),
                  })}
                </span>
                <Button
                  size="sm"
                  disabled={!validation?.ok || validatingTarget || selectedItems.length === 0}
                  onClick={() => void handleStartMigration()}
                >
                  <FolderInput className="h-3.5 w-3.5" />
                  <span>{t("migration.startMigrate")}</span>
                </Button>
              </div>
            </div>
          </>
        ) : step === "running" ? (
          <div className="flex flex-1 flex-col items-center justify-center gap-4 p-8 text-center">
            <Loader2 className="h-8 w-8 animate-spin text-primary" />
            <div className="space-y-1">
              <div className="text-sm font-medium text-foreground">
                {t("migration.runningTitle")}
              </div>
              <p className="max-w-md text-xs text-muted-foreground">
                {verifyHash ? t("migration.runningHintStrict") : t("migration.runningHint")}
              </p>
            </div>
            {activeMigrateProgress && (
              <div className="w-full max-w-md space-y-1.5">
                <div className="h-2 w-full overflow-hidden rounded-full bg-muted">
                  <div
                    className="h-full rounded-full bg-primary transition-all duration-150"
                    style={{
                      width: `${
                        activeMigrateProgress.total > 0
                          ? Math.min(
                              100,
                              Math.round(
                                (activeMigrateProgress.current / activeMigrateProgress.total) * 100
                              )
                            )
                          : 0
                      }%`,
                    }}
                  />
                </div>
                <div className="flex items-center justify-between font-mono text-[11.5px] text-muted-foreground">
                  <span className="truncate pr-2">{activeMigrateProgress.currentItem}</span>
                  <span className="shrink-0 tabular-nums">
                    {activeMigrateProgress.current} / {activeMigrateProgress.total}
                  </span>
                </div>
              </div>
            )}
            {onCancelTask && (
              <Button
                size="sm"
                variant="outline"
                disabled={cancellingTask}
                onClick={onCancelTask}
              >
                {cancellingTask ? t("progress.cancelling") : t("progress.cancel")}
              </Button>
            )}
          </div>
        ) : resultReport ? (
          <>
            <div className="flex-1 overflow-y-auto p-5 space-y-4 text-xs">
              <div className="flex items-center gap-2.5">
                <CheckCircle2
                  className={cn(
                    "h-5 w-5 shrink-0",
                    resultReport.migratedCount > 0 ? "text-emerald-500" : "text-amber-500"
                  )}
                />
                <div className="text-sm font-semibold text-foreground">
                  {resultReport.cancelled
                    ? t("migration.resultCancelled")
                    : t("migration.resultTitle")}
                </div>
              </div>

              <div className="grid grid-cols-4 gap-2.5">
                <div className="rounded-lg border border-border bg-card p-3">
                  <div className="text-[11px] text-muted-foreground">
                    {t("migration.statMigrated")}
                  </div>
                  <div className="mt-1 text-base font-semibold tabular-nums text-emerald-600 dark:text-emerald-400">
                    {resultReport.migratedCount} / {resultReport.totalRequested}
                  </div>
                </div>
                <div className="rounded-lg border border-border bg-card p-3">
                  <div className="text-[11px] text-muted-foreground">
                    {t("migration.statFreed")}
                  </div>
                  <div className="mt-1 text-base font-semibold tabular-nums text-foreground">
                    {formatBytes(resultReport.immediateFreedBytes)}
                  </div>
                </div>
                <div className="rounded-lg border border-border bg-card p-3">
                  <div className="text-[11px] text-muted-foreground">
                    {t("migration.statPendingReboot")}
                  </div>
                  <div className="mt-1 text-base font-semibold tabular-nums text-amber-600 dark:text-amber-400">
                    {resultReport.pendingRebootCount + resultReport.pendingCleanupCount}
                  </div>
                </div>
                <div className="rounded-lg border border-border bg-card p-3">
                  <div className="text-[11px] text-muted-foreground">
                    {t("migration.statFailed")}
                  </div>
                  <div className="mt-1 text-base font-semibold tabular-nums text-destructive">
                    {resultReport.failedCount} / {resultReport.skippedCount}
                  </div>
                </div>
              </div>

              {resultReport.pendingRebootCount > 0 && (
                <div className="flex items-start gap-2 rounded-lg border border-amber-500/25 bg-amber-500/10 p-3 leading-relaxed text-amber-700 dark:text-amber-300">
                  <Info className="mt-0.5 h-4 w-4 shrink-0" />
                  <span>
                    {t("migration.pendingRebootNotice", {
                      count: resultReport.pendingRebootCount,
                      size: formatBytes(resultReport.pendingRebootBytes),
                    })}
                  </span>
                </div>
              )}

              {resultReport.pendingCleanupCount > 0 && (
                <div className="flex items-center justify-between gap-3 rounded-lg border border-amber-500/25 bg-amber-500/10 p-3 leading-relaxed text-amber-700 dark:text-amber-300">
                  <div className="flex items-start gap-2">
                    <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
                    <span>
                      {t("migration.pendingCleanupNotice", {
                        count: resultReport.pendingCleanupCount,
                        size: formatBytes(resultReport.pendingCleanupBytes),
                      })}
                    </span>
                  </div>
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={cleaningPending}
                    onClick={() => void handleProcessPendingCleanups()}
                    className="shrink-0"
                  >
                    {cleaningPending && <Loader2 className="h-3 w-3 animate-spin" />}
                    <span>
                      {t("migration.cleanupNow", { count: resultReport.pendingCleanupCount })}
                    </span>
                  </Button>
                </div>
              )}

              {resultReport.errors.length > 0 && (
                <div className="rounded-lg border border-destructive/30 bg-destructive/8 p-3 space-y-1">
                  {resultReport.errors.slice(0, 12).map((err, i) => (
                    <div key={i} className="text-[11.5px] text-destructive">
                      • {err}
                    </div>
                  ))}
                </div>
              )}

              {/* Detail list */}
              {resultReport.items.length > 0 && (
                <div className="max-h-56 overflow-y-auto rounded-lg border border-border bg-card divide-y divide-border/50">
                  {resultReport.items.map((it, idx) => (
                    <div
                      key={`${it.oldPath}-${idx}`}
                      className="flex items-center justify-between gap-2 px-3 py-1.5 text-[11.5px]"
                    >
                      <div className="min-w-0">
                        <div className="truncate font-medium text-foreground">{it.displayName}</div>
                        <div className="truncate text-muted-foreground">{it.message}</div>
                      </div>
                      <span
                        className={cn(
                          "shrink-0 rounded px-1.5 py-0.5 font-mono text-[10.5px]",
                          it.status === "migrated"
                            ? "bg-emerald-500/12 text-emerald-600 dark:text-emerald-400"
                            : it.status.startsWith("migrated_")
                              ? "bg-amber-500/12 text-amber-600 dark:text-amber-400"
                              : "bg-destructive/12 text-destructive"
                        )}
                      >
                        {formatBytes(it.fileSize)}
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </div>

            <div className="flex items-center justify-between border-t border-border bg-surface px-5 py-3">
              <div className="flex items-center gap-2">
                <Button
                  size="sm"
                  variant="secondary"
                  onClick={() => void revealInExplorer(resultReport.targetDir)}
                >
                  <FolderOpen className="h-3.5 w-3.5" />
                  <span>{t("migration.openTargetDir")}</span>
                </Button>
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => {
                    setStep("select");
                    setResultReport(null);
                    void loadScan();
                  }}
                >
                  <RefreshCw className="h-3.5 w-3.5" />
                  <span>{t("migration.rescanAfter")}</span>
                </Button>
              </div>
              <Button size="sm" onClick={onClose}>
                {t("common.close")}
              </Button>
            </div>
          </>
        ) : null}
      </div>
    </div>
  );
};
