import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AlertCircle,
  CheckCircle2,
  CloudDownload,
  Download,
  FileText,
  FileUp,
  FolderOpen,
  Loader2,
  MonitorSmartphone,
  PackageCheck,
  RefreshCw,
  SearchX,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  Wand2,
} from "lucide-react";
import type {
  ActiveAppFontEntry,
  ActiveAppFontsResult,
  FontRecord,
  PackageFontsReport,
  ResolveFontsReport,
  TargetAppInfo,
} from "../types";
import {
  extractActiveAppFonts,
  extractDocumentFontsFromFile,
  packageProjectFonts,
  resolveAndInstallFonts,
  revealInExplorer,
} from "../lib/tauri";
import { useI18n } from "../lib/i18n";
import { cn } from "../lib/utils";
import { DIRECT_BRIDGE_APPS, TargetAppIcon } from "./FontToolbar";
import { Button } from "./ui/button";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "./ui/dialog";

interface FontResolveDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  initialNames?: string[];
  initialDocName?: string | null;
  initialDocPath?: string | null;
  targetApp: TargetAppInfo;
  targetMode: string;
  publicCatalogReady?: boolean;
  onTargetModeChange: (mode: string) => void;
  onResolved: (report: ResolveFontsReport) => Promise<void> | void;
  onLibraryChanged?: () => Promise<void> | void;
  onSelectFont?: (font: FontRecord) => void;
  onNotify: (msg: string) => void;
}

type SourceTab = "app" | "doc" | "manual";
type AppFontFilter = "missing" | "all" | "restricted";

const SAMPLE_NAMES = `SourceHanSansCN-Bold
Alibaba PuHuiTi 2.0
FZXiaoBiaoSong-B05S
Inter`;

const DIRECT_APP_OPTIONS: Array<{ value: string; label: string }> = [
  { value: "photoshop", label: "Photoshop" },
  { value: "illustrator", label: "Illustrator" },
  { value: "indesign", label: "InDesign" },
  { value: "coreldraw", label: "CorelDRAW" },
  { value: "aftereffects", label: "After Effects" },
  { value: "powerpoint", label: "PowerPoint" },
  { value: "wps", label: "WPS 演示" },
  { value: "word", label: "Word / WPS 文字" },
];

function getParentDir(filePath?: string | null): string | null {
  if (!filePath) return null;
  const trimmed = filePath.trim().replace(/[\\/]+$/, "");
  const lastSlash = Math.max(trimmed.lastIndexOf("/"), trimmed.lastIndexOf("\\"));
  if (lastSlash <= 0) return null;
  return trimmed.slice(0, lastSlash);
}

function joinDir(dir: string, folderName: string): string {
  const cleanDir = dir.replace(/[\\/]+$/, "");
  const sep = cleanDir.includes("\\") ? "\\" : "/";
  const cleanFolder = folderName.trim().replace(/[\\/:*?"<>|]/g, "_") || "Fonts";
  return `${cleanDir}${sep}${cleanFolder}`;
}

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 KB";
  if (bytes >= 1024 * 1024) {
    return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
  }
  return `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

function parseFontNames(raw: string): string[] {
  return raw
    .split(/[\r\n,;，；]+/)
    .map((s) => s.trim())
    .filter(Boolean);
}

function statusSortRank(status: string): number {
  switch (status) {
    case "missing_matched_cloud":
      return 0;
    case "missing_matched_local":
      return 1;
    case "installed":
      return 3;
    default:
      return 2;
  }
}

export const FontResolveDialog: React.FC<FontResolveDialogProps> = ({
  open,
  onOpenChange,
  initialNames,
  initialDocName,
  initialDocPath,
  targetApp,
  targetMode,
  publicCatalogReady = false,
  onTargetModeChange,
  onResolved,
  onLibraryChanged,
  onSelectFont,
  onNotify,
}) => {
  const { t } = useI18n();
  const [sourceTab, setSourceTab] = useState<SourceTab>("app");
  const [inputText, setInputText] = useState("");
  const [docBanner, setDocBanner] = useState<string | null>(null);
  const [docExtractedNames, setDocExtractedNames] = useState<string[]>([]);
  const [extractingDoc, setExtractingDoc] = useState(false);
  const [docDragging, setDocDragging] = useState(false);
  const docInputRef = useRef<HTMLInputElement>(null);

  const [readingActive, setReadingActive] = useState(false);
  const [activeError, setActiveError] = useState<string | null>(null);
  const [activeAppResult, setActiveAppResult] = useState<ActiveAppFontsResult | null>(
    null
  );
  const [activeFilterMode, setActiveFilterMode] = useState<AppFontFilter>("missing");

  const [installMode, setInstallMode] = useState<"install" | "activate">("install");
  const [syncCloudFirst, setSyncCloudFirst] = useState(true);
  const [running, setRunning] = useState(false);
  const [report, setReport] = useState<ResolveFontsReport | null>(null);

  const [packageFolderName, setPackageFolderName] = useState("Fonts");
  const [skipRestricted, setSkipRestricted] = useState(false);
  const [packaging, setPackaging] = useState(false);
  const [packageReport, setPackageReport] = useState<PackageFontsReport | null>(null);

  const effectiveAppKind =
    targetMode === "auto" ? targetApp.appKind : targetMode;
  const canReadDirect = DIRECT_BRIDGE_APPS.has(effectiveAppKind);
  const effectiveAppLabel = useMemo(() => {
    if (targetMode === "auto") {
      return targetApp.appKind !== "unknown"
        ? targetApp.displayLabel
        : t("resolve.activeAppDetecting");
    }
    return (
      DIRECT_APP_OPTIONS.find((o) => o.value === targetMode)?.label || targetMode
    );
  }, [targetApp.appKind, targetApp.displayLabel, targetMode, t]);

  const applyActiveAppResult = useCallback(
    (res: ActiveAppFontsResult, preferredFilter?: AppFontFilter) => {
      setActiveAppResult(res);
      setActiveError(null);
      setDocBanner(null);
      setDocExtractedNames([]);
      const nextMode: AppFontFilter =
        preferredFilter ?? (res.missingFontNames.length > 0 ? "missing" : "all");
      setActiveFilterMode(nextMode);
      const chosenNames =
        nextMode === "missing" ? res.missingFontNames : res.allFontNames;
      setInputText(chosenNames.join("\n"));
    },
    []
  );

  const handleReadActiveApp = useCallback(
    async (silent = false, modeOverride?: string) => {
      const modeToUse = modeOverride ?? targetMode;
      setReadingActive(true);
      if (!silent) {
        setActiveError(null);
      }
      try {
        const res = await extractActiveAppFonts(modeToUse);
        applyActiveAppResult(res);
        if (!silent) {
          onNotify(
            t("resolve.activeSummary", {
              app: res.appLabel,
              doc: res.documentName,
              total: res.allFontNames.length,
              missing: res.missingFontNames.length,
            })
          );
        }
      } catch (err) {
        const msg = String(err instanceof Error ? err.message : err);
        setActiveError(msg);
        if (!silent) {
          onNotify(msg);
        }
      } finally {
        setReadingActive(false);
      }
    },
    [applyActiveAppResult, onNotify, t, targetMode]
  );

  const wasOpenRef = useRef(false);
  useEffect(() => {
    const justOpened = open && !wasOpenRef.current;
    wasOpenRef.current = open;
    if (!open) return;

    if (initialNames && initialNames.length > 0) {
      setActiveAppResult(null);
      setActiveError(null);
      setPackageReport(null);
      setReport(null);
      setInputText(initialNames.join("\n"));
      if (initialDocName) {
        setSourceTab("doc");
        setDocExtractedNames(initialNames);
        setDocBanner(
          t("resolve.docExtracted", {
            name: initialDocName,
            count: initialNames.length,
          })
        );
      } else {
        setSourceTab("manual");
        setDocExtractedNames([]);
      }
      return;
    }

    if (justOpened) {
      setSourceTab("app");
      setActiveError(null);
      setReport(null);
      setPackageReport(null);
      setDocBanner(null);
      setDocExtractedNames([]);
      if (canReadDirect) {
        void handleReadActiveApp(true);
      }
    }
  }, [open, initialNames, initialDocName, canReadDirect, handleReadActiveApp, t]);

  const handleSwitchFilterMode = (mode: AppFontFilter) => {
    setActiveFilterMode(mode);
    if (!activeAppResult) return;
    if (mode === "missing") {
      setInputText(activeAppResult.missingFontNames.join("\n"));
    } else if (mode === "all") {
      setInputText(activeAppResult.allFontNames.join("\n"));
    }
  };

  const handleExtractFile = async (file: File) => {
    setExtractingDoc(true);
    setSourceTab("doc");
    try {
      const res = await extractDocumentFontsFromFile(file);
      setActiveAppResult(null);
      setActiveError(null);
      setPackageReport(null);
      setReport(null);
      setDocExtractedNames(res.fontNames);
      if (res.fontNames.length > 0) {
        setInputText(res.fontNames.join("\n"));
        const msg = t("resolve.docExtracted", {
          name: res.fileName,
          count: res.fontNames.length,
        });
        setDocBanner(msg);
        onNotify(msg);
      } else {
        const msg = t("resolve.docEmpty", { name: res.fileName });
        setDocBanner(msg);
        onNotify(msg);
      }
    } catch (err) {
      onNotify(String(err));
    } finally {
      setExtractingDoc(false);
    }
  };

  const handleRun = async () => {
    const names = parseFontNames(inputText);
    if (names.length === 0) {
      onNotify(t("resolve.emptyInput"));
      return;
    }
    setRunning(true);
    try {
      const res = await resolveAndInstallFonts(names, {
        autoDownload: true,
        installMode,
        syncCloudFirst,
      });
      setReport(res);
      await onResolved(res);
      if (activeAppResult && canReadDirect) {
        try {
          const refreshed = await extractActiveAppFonts(targetMode);
          const preserveFilter: AppFontFilter =
            activeFilterMode === "all" ? "all" : "missing";
          applyActiveAppResult(refreshed, preserveFilter);
        } catch {
          // ignore refresh errors after resolve
        }
      }
      onNotify(
        t("resolve.doneSummary", {
          matched: res.matched,
          total: res.total,
          installed: res.installedOrActivated,
        })
      );
    } catch (err) {
      onNotify(String(err));
    } finally {
      setRunning(false);
    }
  };

  const effectiveProjectDir =
    activeAppResult?.projectDir || getParentDir(initialDocPath) || null;
  const effectiveDocName =
    activeAppResult?.documentName || initialDocName || null;

  const riskSummary = useMemo(() => {
    const entries = activeAppResult?.fonts || [];
    let safe = 0;
    let check = 0;
    let restricted = 0;
    for (const f of entries) {
      if (
        f.licenseTier === "open_source" ||
        f.licenseTier === "free_commercial" ||
        f.licenseTier === "purchased"
      ) {
        safe += 1;
      } else if (f.licenseTier === "restricted") {
        restricted += 1;
      } else {
        check += 1;
      }
    }
    return { total: entries.length, safe, check, restricted };
  }, [activeAppResult]);

  const displayedAppFonts = useMemo(() => {
    const entries = activeAppResult?.fonts || [];
    const filtered = entries.filter((f) => {
      if (activeFilterMode === "missing") return f.status !== "installed";
      if (activeFilterMode === "restricted") return f.licenseTier === "restricted";
      return true;
    });
    return [...filtered].sort(
      (a, b) => statusSortRank(a.status) - statusSortRank(b.status)
    );
  }, [activeAppResult, activeFilterMode]);

  const resolveCount = useMemo(() => parseFontNames(inputText).length, [inputText]);

  const packageFontNames = useMemo(() => {
    if (
      sourceTab === "app" &&
      activeAppResult &&
      activeAppResult.allFontNames.length > 0
    ) {
      return activeAppResult.allFontNames;
    }
    return parseFontNames(inputText);
  }, [sourceTab, activeAppResult, inputText]);

  const handlePackageFonts = async () => {
    if (packageFontNames.length === 0) {
      onNotify(t("package.emptyFonts"));
      return;
    }
    setPackaging(true);
    try {
      const res = await packageProjectFonts({
        names: packageFontNames,
        projectDir: effectiveProjectDir,
        folderName: packageFolderName || "Fonts",
        documentName: effectiveDocName || undefined,
        appLabel: activeAppResult?.appLabel || effectiveAppLabel,
        autoDownload: true,
        syncCloudFirst,
        skipRestricted,
      });
      if (!res) return;
      setPackageReport(res);
      if (res.downloadedCount > 0 && onLibraryChanged) {
        await onLibraryChanged();
      }
      onNotify(
        t("package.doneSummary", {
          count: res.packagedCount,
          size: formatBytes(res.totalBytes),
          dir: res.targetDir,
        })
      );
    } catch (err) {
      onNotify(String(err instanceof Error ? err.message : err));
    } finally {
      setPackaging(false);
    }
  };

  const statusBadge = (status: string) => {
    switch (status) {
      case "downloaded_and_installed":
      case "installed":
      case "already_installed":
        return "border-emerald-500/40 bg-emerald-500/15 text-emerald-500";
      case "downloaded_and_activated":
      case "activated":
        return "border-sky-500/40 bg-sky-500/15 text-sky-500";
      case "matched_cloud":
        return "border-amber-500/40 bg-amber-500/15 text-amber-500";
      default:
        return "border-border bg-muted text-muted-foreground";
    }
  };

  const statusLabel = (status: string) => {
    switch (status) {
      case "downloaded_and_installed":
        return t("resolve.statusDownloadedInstalled");
      case "downloaded_and_activated":
        return t("resolve.statusDownloadedActivated");
      case "installed":
        return t("resolve.statusInstalled");
      case "already_installed":
        return t("resolve.statusAlreadyInstalled");
      case "activated":
        return t("resolve.statusActivated");
      case "matched_cloud":
        return t("resolve.statusMatchedCloud");
      default:
        return t("resolve.statusNotFound");
    }
  };

  const dotClass = (entry: ActiveAppFontEntry) => {
    switch (entry.status) {
      case "installed":
        return "bg-emerald-500";
      case "missing_matched_local":
        return "bg-sky-500";
      case "missing_matched_cloud":
        return "bg-amber-500";
      default:
        return "bg-muted-foreground/45";
    }
  };

  const statusTextClass = (entry: ActiveAppFontEntry) => {
    switch (entry.status) {
      case "installed":
        return "text-emerald-600 dark:text-emerald-400";
      case "missing_matched_local":
        return "text-sky-600 dark:text-sky-400";
      case "missing_matched_cloud":
        return "text-amber-600 dark:text-amber-400";
      default:
        return "text-muted-foreground";
    }
  };

  const chipStatusHint = (entry: ActiveAppFontEntry) => {
    switch (entry.status) {
      case "installed":
        return t("resolve.chipInstalled");
      case "missing_matched_local":
        return t("resolve.chipLocalMatch");
      case "missing_matched_cloud":
        return t("resolve.chipCloudMatch");
      default:
        return t("resolve.chipMissing");
    }
  };

  const destPreviewPath = effectiveProjectDir
    ? joinDir(effectiveProjectDir, packageFolderName || "Fonts")
    : null;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        onDragOver={(e) => {
          e.preventDefault();
          setDocDragging(true);
        }}
        onDragLeave={() => setDocDragging(false)}
        onDrop={(e) => {
          e.preventDefault();
          setDocDragging(false);
          const f = e.dataTransfer.files?.[0];
          if (f) void handleExtractFile(f);
        }}
        className="max-w-[660px] p-0 max-h-[86vh] flex flex-col overflow-hidden"
      >
        {/* Clean Header + 3-Tab Segmented Switcher */}
        <DialogHeader className="shrink-0 border-b border-border/70 px-5 pt-4 pb-3 space-y-2.5 pr-10">
          <div className="flex items-center justify-between gap-2">
            <DialogTitle className="flex items-center gap-2 text-[15px]">
              <Wand2 className="h-4 w-4 text-primary shrink-0" />
              <span>{t("resolve.title")}</span>
            </DialogTitle>
            {publicCatalogReady && (
              <span className="inline-flex items-center gap-1 rounded-full border border-emerald-500/35 bg-emerald-500/10 px-2 py-0.5 text-[10.5px] font-medium text-emerald-600 dark:text-emerald-400 shrink-0">
                <CloudDownload className="h-3 w-3" />
                <span>{t("resolve.publicSourceBadge")}</span>
              </span>
            )}
          </div>

          <div className="inline-flex w-full rounded-lg border border-border bg-surface/60 p-0.5 text-[11.5px]">
            <button
              type="button"
              onClick={() => setSourceTab("app")}
              className={cn(
                "flex-1 inline-flex items-center justify-center gap-1.5 rounded-md px-2.5 py-1.5 transition-colors",
                sourceTab === "app"
                  ? "bg-background text-foreground font-medium shadow-sm"
                  : "text-muted-foreground hover:text-foreground"
              )}
            >
              <MonitorSmartphone className="h-3.5 w-3.5" />
              <span>{t("resolve.tabApp")}</span>
            </button>
            <button
              type="button"
              onClick={() => setSourceTab("doc")}
              className={cn(
                "flex-1 inline-flex items-center justify-center gap-1.5 rounded-md px-2.5 py-1.5 transition-colors",
                sourceTab === "doc"
                  ? "bg-background text-foreground font-medium shadow-sm"
                  : "text-muted-foreground hover:text-foreground"
              )}
            >
              <FileUp className="h-3.5 w-3.5" />
              <span>{t("resolve.tabDoc")}</span>
            </button>
            <button
              type="button"
              onClick={() => setSourceTab("manual")}
              className={cn(
                "flex-1 inline-flex items-center justify-center gap-1.5 rounded-md px-2.5 py-1.5 transition-colors",
                sourceTab === "manual"
                  ? "bg-background text-foreground font-medium shadow-sm"
                  : "text-muted-foreground hover:text-foreground"
              )}
            >
              <FileText className="h-3.5 w-3.5" />
              <span>{t("resolve.tabManual")}</span>
              {resolveCount > 0 && (
                <span className="rounded-full bg-primary/15 px-1.5 py-px font-mono text-[10px] text-primary">
                  {resolveCount}
                </span>
              )}
            </button>
          </div>
        </DialogHeader>

        {/* Focused Scrollable Body */}
        <div className="flex-1 overflow-y-auto px-5 py-3.5 space-y-3 text-xs">
          {/* Tab 1: Active Open App */}
          {sourceTab === "app" && (
            <div className="space-y-3">
              {/* Sleek 1-Row App Selector Bar */}
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2 min-w-0">
                  <TargetAppIcon kind={effectiveAppKind} />
                  <select
                    value={targetMode}
                    onChange={(e) => {
                      const next = e.target.value;
                      onTargetModeChange(next);
                      const nextKind = next === "auto" ? targetApp.appKind : next;
                      if (DIRECT_BRIDGE_APPS.has(nextKind)) {
                        void handleReadActiveApp(false, next);
                      }
                    }}
                    className="h-8 rounded-md border border-border bg-background px-2.5 text-xs font-medium text-foreground focus:border-primary focus:outline-none"
                  >
                    <option value="auto">
                      {t("resolve.activeAppAuto")}
                      {targetApp.appKind !== "unknown"
                        ? ` (${targetApp.displayLabel})`
                        : ""}
                    </option>
                    {DIRECT_APP_OPTIONS.map((opt) => (
                      <option key={opt.value} value={opt.value}>
                        {opt.label}
                      </option>
                    ))}
                  </select>
                </div>

                <Button
                  type="button"
                  size="sm"
                  variant={activeAppResult ? "secondary" : "default"}
                  disabled={readingActive || !canReadDirect}
                  onClick={() => void handleReadActiveApp(false)}
                  className="h-8 gap-1.5 text-xs"
                >
                  {readingActive ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <RefreshCw className="h-3.5 w-3.5" />
                  )}
                  <span>
                    {readingActive
                      ? t("resolve.readingActive")
                      : t("resolve.readActiveBtn")}
                  </span>
                </Button>
              </div>

              {!canReadDirect && (
                <div className="flex flex-col items-center justify-center gap-2 rounded-xl border border-dashed border-border bg-surface/40 px-4 py-7 text-center">
                  <MonitorSmartphone className="h-6 w-6 text-muted-foreground/60" />
                  <div className="text-xs text-muted-foreground max-w-sm">
                    {effectiveAppKind === "unknown"
                      ? t("resolve.activeAppDetecting")
                      : t("resolve.activeAppUnsupported", { app: effectiveAppLabel })}
                  </div>
                  <div className="flex items-center gap-2 pt-1">
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      onClick={() => setSourceTab("doc")}
                      className="h-7 text-[11px]"
                    >
                      {t("resolve.tabDoc")}
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      onClick={() => setSourceTab("manual")}
                      className="h-7 text-[11px]"
                    >
                      {t("resolve.tabManual")}
                    </Button>
                  </div>
                </div>
              )}

              {activeError && (
                <div className="flex items-start gap-2 rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-[11.5px] text-amber-600 dark:text-amber-400">
                  <AlertCircle className="h-4 w-4 shrink-0 mt-0.5" />
                  <span className="leading-snug">{activeError}</span>
                </div>
              )}

              {activeAppResult && (
                <div className="rounded-xl border border-border bg-card/65 p-3.5 space-y-2.5">
                  {/* Top Info + Inline Risk Pill */}
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div className="min-w-0 space-y-0.5 flex-1">
                      <div className="flex items-center gap-1.5 text-xs font-medium text-foreground">
                        <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-emerald-500" />
                        <span className="truncate">
                          {activeAppResult.appLabel} · 《{activeAppResult.documentName}》
                        </span>
                      </div>
                      <div
                        title={activeAppResult.projectDir || undefined}
                        className="truncate pl-5 text-[11px] text-muted-foreground"
                      >
                        {activeAppResult.projectDir || t("resolve.activeUnsaved")}
                      </div>
                    </div>

                    {riskSummary.total > 0 && (
                      <div
                        title={t("resolve.riskAuditTitle")}
                        className={cn(
                          "inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-[10.5px] font-medium shrink-0",
                          riskSummary.restricted > 0
                            ? "border-rose-500/35 bg-rose-500/10 text-rose-600 dark:text-rose-400"
                            : riskSummary.check > 0
                              ? "border-amber-500/35 bg-amber-500/10 text-amber-600 dark:text-amber-400"
                              : "border-emerald-500/35 bg-emerald-500/10 text-emerald-600 dark:text-emerald-400"
                        )}
                      >
                        {riskSummary.restricted > 0 || riskSummary.check > 0 ? (
                          <ShieldAlert className="h-3 w-3 shrink-0" />
                        ) : (
                          <ShieldCheck className="h-3 w-3 shrink-0" />
                        )}
                        <span className="tabular-nums">
                          {t("resolve.riskSafe", { count: riskSummary.safe })} ·{" "}
                          {t("resolve.riskCheck", { count: riskSummary.check })} ·{" "}
                          {t("resolve.riskRestricted", { count: riskSummary.restricted })}
                        </span>
                      </div>
                    )}
                  </div>

                  {/* Filter Mini-Pills */}
                  <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border/60 pt-2">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => handleSwitchFilterMode("missing")}
                        className={cn(
                          "rounded-md border px-2 py-0.5 text-[11px] transition-colors",
                          activeFilterMode === "missing"
                            ? "border-primary/50 bg-primary/12 text-primary font-medium"
                            : "border-border bg-background text-muted-foreground hover:text-foreground"
                        )}
                      >
                        {t("resolve.filterMissingOnly", {
                          count: activeAppResult.missingFontNames.length,
                        })}
                      </button>
                      <button
                        type="button"
                        onClick={() => handleSwitchFilterMode("all")}
                        className={cn(
                          "rounded-md border px-2 py-0.5 text-[11px] transition-colors",
                          activeFilterMode === "all"
                            ? "border-primary/50 bg-primary/12 text-primary font-medium"
                            : "border-border bg-background text-muted-foreground hover:text-foreground"
                        )}
                      >
                        {t("resolve.filterAllFonts", {
                          count: activeAppResult.allFontNames.length,
                        })}
                      </button>
                      {riskSummary.restricted > 0 && (
                        <button
                          type="button"
                          onClick={() => handleSwitchFilterMode("restricted")}
                          className={cn(
                            "rounded-md border px-2 py-0.5 text-[11px] transition-colors",
                            activeFilterMode === "restricted"
                              ? "border-rose-500/50 bg-rose-500/12 text-rose-500 font-medium"
                              : "border-border bg-background text-muted-foreground hover:text-foreground"
                          )}
                        >
                          {t("resolve.filterRestricted", {
                            count: riskSummary.restricted,
                          })}
                        </button>
                      )}
                    </div>

                    <button
                      type="button"
                      onClick={() => setSourceTab("manual")}
                      className="text-[11px] text-primary hover:underline shrink-0"
                    >
                      {t("resolve.editManually")}
                    </button>
                  </div>

                  {/* Clean 2-Column Scannable Font List */}
                  {displayedAppFonts.length > 0 ? (
                    <div className="max-h-[240px] overflow-y-auto grid grid-cols-1 sm:grid-cols-2 gap-1.5 pr-1">
                      {displayedAppFonts.map((f, idx) => {
                        const riskTag =
                          f.licenseTier === "restricted"
                            ? {
                                label: t("license.restricted"),
                                cls: "bg-rose-500/12 text-rose-600 dark:text-rose-400",
                              }
                            : f.licenseTier === "purchased"
                              ? {
                                  label: t("license.purchased"),
                                  cls: "bg-sky-500/12 text-sky-600 dark:text-sky-400",
                                }
                              : f.licenseTier === "open_source" ||
                                  f.licenseTier === "free_commercial"
                                ? {
                                    label: t("license.freeCommercial"),
                                    cls: "bg-emerald-500/12 text-emerald-600 dark:text-emerald-400",
                                  }
                                : null;
                        return (
                          <div
                            key={`${f.name}-${idx}`}
                            title={
                              f.matchedDisplayName
                                ? `${f.name} → ${f.matchedDisplayName} (${chipStatusHint(f)})${f.licenseNote ? ` — ${f.licenseNote}` : ""}`
                                : `${f.name} (${chipStatusHint(f)})${f.licenseNote ? ` — ${f.licenseNote}` : ""}`
                            }
                            className="flex items-center justify-between gap-2 rounded-lg border border-border/80 bg-background/80 px-2.5 py-1.5 transition-colors hover:border-border"
                          >
                            <div className="flex items-center gap-2 min-w-0">
                              <span
                                className={cn(
                                  "h-1.5 w-1.5 rounded-full shrink-0",
                                  dotClass(f)
                                )}
                              />
                              <span className="truncate text-[11.5px] font-medium text-foreground">
                                {f.name}
                              </span>
                            </div>

                            <div className="flex items-center gap-1.5 shrink-0">
                              <span
                                className={cn(
                                  "text-[10.5px]",
                                  statusTextClass(f)
                                )}
                              >
                                {chipStatusHint(f)}
                              </span>
                              {riskTag && (
                                <span
                                  className={cn(
                                    "rounded px-1.5 py-px text-[9.5px] font-medium",
                                    riskTag.cls
                                  )}
                                >
                                  {riskTag.label}
                                </span>
                              )}
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  ) : (
                    <div className="rounded-lg border border-dashed border-border/70 py-4 text-center text-[11px] text-muted-foreground">
                      {activeAppResult.missingFontNames.length === 0 &&
                      activeFilterMode === "missing"
                        ? t("resolve.allInstalledHint")
                        : t("resolve.emptyFiltered")}
                    </div>
                  )}

                  {activeAppResult.missingFontNames.length === 0 &&
                    activeAppResult.allFontNames.length > 0 &&
                    activeFilterMode !== "missing" && (
                      <div className="text-[11px] text-emerald-600 dark:text-emerald-400">
                        {t("resolve.allInstalledHint")}
                      </div>
                    )}
                </div>
              )}
            </div>
          )}

          {/* Tab 2: Design Document Drop / Extract */}
          {sourceTab === "doc" && (
            <div className="space-y-3">
              <div
                className={cn(
                  "flex flex-col items-center justify-center gap-2.5 rounded-xl border border-dashed px-4 py-6 text-center transition-colors",
                  docDragging
                    ? "border-primary bg-primary/10"
                    : "border-border bg-surface/40 hover:border-primary/40"
                )}
              >
                <div className="h-9 w-9 rounded-lg bg-primary/12 text-primary flex items-center justify-center">
                  {extractingDoc ? (
                    <Loader2 className="h-4 w-4 animate-spin" />
                  ) : (
                    <FileUp className="h-4 w-4" />
                  )}
                </div>
                <div className="space-y-0.5">
                  <div className="font-medium text-foreground">
                    {t("resolve.dropDocTitle")}
                  </div>
                  <div className="text-[11px] text-muted-foreground">
                    {t("resolve.dropDocHint")}
                  </div>
                </div>
                <input
                  ref={docInputRef}
                  type="file"
                  accept=".pptx,.potx,.ppsx,.docx,.dotx,.svg,.psd,.psb,.idml,.ai"
                  className="hidden"
                  onChange={(e) => {
                    const f = e.target.files?.[0];
                    if (f) void handleExtractFile(f);
                    e.currentTarget.value = "";
                  }}
                />
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={extractingDoc}
                  onClick={() => docInputRef.current?.click()}
                  className="h-7.5 text-[11.5px]"
                >
                  {t("resolve.pickDocBtn")}
                </Button>
              </div>

              {docBanner && (
                <div className="flex items-center justify-between gap-2 rounded-lg border border-primary/30 bg-primary/10 px-3 py-2 text-[11px] text-primary">
                  <div className="flex items-center gap-2 min-w-0">
                    <FileText className="h-3.5 w-3.5 shrink-0" />
                    <span className="truncate">{docBanner}</span>
                  </div>
                  <button
                    type="button"
                    onClick={() => setSourceTab("manual")}
                    className="shrink-0 font-medium hover:underline"
                  >
                    {t("resolve.editManually")}
                  </button>
                </div>
              )}

              {docExtractedNames.length > 0 && (
                <div className="max-h-44 overflow-y-auto grid grid-cols-1 sm:grid-cols-2 gap-1.5 pr-1">
                  {docExtractedNames.map((name, idx) => (
                    <div
                      key={`${name}-${idx}`}
                      className="rounded-lg border border-border/80 bg-card/70 px-2.5 py-1.5 text-[11.5px] font-medium text-foreground truncate"
                    >
                      {name}
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          {/* Tab 3: Manual Font Name List */}
          {sourceTab === "manual" && (
            <div className="space-y-2">
              <div className="flex items-center justify-between">
                <span className="text-[11.5px] font-medium text-foreground">
                  {t("resolve.inputLabel")}
                </span>
                <div className="flex items-center gap-3">
                  {resolveCount > 0 && (
                    <span className="text-[11px] text-muted-foreground">
                      {t("resolve.parsedCount", { count: resolveCount })}
                    </span>
                  )}
                  <button
                    type="button"
                    onClick={() => setInputText(SAMPLE_NAMES)}
                    className="text-[11px] text-primary hover:underline"
                  >
                    {t("resolve.fillSample")}
                  </button>
                </div>
              </div>
              <textarea
                rows={7}
                value={inputText}
                onChange={(e) => setInputText(e.target.value)}
                placeholder={t("resolve.placeholder")}
                className="w-full rounded-xl border border-border bg-background p-3 font-mono text-xs leading-relaxed text-foreground placeholder:text-muted-foreground/70 focus:border-primary focus:outline-none"
              />
            </div>
          )}

          {/* Package Result Banner */}
          {packageReport && (
            <div className="space-y-1.5 rounded-xl border border-emerald-500/35 bg-emerald-500/10 px-3 py-2.5 text-[11px]">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-1.5 min-w-0 text-emerald-600 dark:text-emerald-400 font-medium">
                  <CheckCircle2 className="h-3.5 w-3.5 shrink-0" />
                  <span className="truncate">
                    {t("package.doneSummary", {
                      count: packageReport.packagedCount,
                      size: formatBytes(packageReport.totalBytes),
                      dir: packageReport.targetDir,
                    })}
                  </span>
                </div>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={() => {
                    revealInExplorer(packageReport.targetDir).catch((err) =>
                      onNotify(String(err))
                    );
                  }}
                  className="h-6 gap-1 px-2 text-[10.5px] shrink-0"
                >
                  <FolderOpen className="h-3 w-3" />
                  <span>{t("package.openFolder")}</span>
                </Button>
              </div>
              {packageReport.missingNames.length > 0 && (
                <div className="text-amber-600 dark:text-amber-400">
                  {t("package.missingNote", {
                    count: packageReport.missingNames.length,
                    names: packageReport.missingNames.join(", "),
                  })}
                </div>
              )}
            </div>
          )}

          {/* Resolve Result List */}
          {report && (
            <div className="space-y-2 border-t border-border/70 pt-3">
              <div className="flex items-center justify-between text-[11px] text-muted-foreground">
                <span>
                  {t("resolve.doneSummary", {
                    matched: report.matched,
                    total: report.total,
                    installed: report.installedOrActivated,
                  })}
                </span>
                <span className="font-mono">
                  ↓ {report.downloaded} · ✕ {report.notFound}
                </span>
              </div>

              <div className="max-h-40 overflow-y-auto space-y-1.5 pr-1">
                {report.items.map((item, idx) => (
                  <div
                    key={`${item.requestedName}-${idx}`}
                    onClick={() => {
                      if (item.font && onSelectFont) {
                        onSelectFont(item.font);
                      }
                    }}
                    className={cn(
                      "rounded-lg border border-border bg-card px-3 py-2 space-y-1 transition-colors",
                      item.font && onSelectFont
                        ? "cursor-pointer hover:border-primary/40"
                        : ""
                    )}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-1.5 min-w-0">
                        {item.status === "not_found" ? (
                          <SearchX className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
                        ) : (
                          <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-emerald-500" />
                        )}
                        <span className="truncate font-mono font-medium text-foreground">
                          {item.requestedName}
                        </span>
                      </div>
                      <span
                        className={cn(
                          "shrink-0 rounded border px-1.5 py-0.5 text-[10px] font-medium",
                          statusBadge(item.status)
                        )}
                      >
                        {statusLabel(item.status)}
                      </span>
                    </div>

                    <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-muted-foreground">
                      <span>{item.message}</span>
                      {item.matchedBy && (
                        <span className="rounded bg-surface px-1.5 py-px font-mono text-[10px] text-primary">
                          {item.matchedBy}
                        </span>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>

        {/* Sticky Action Footer */}
        <div className="shrink-0 border-t border-border bg-surface/65 px-5 py-3 space-y-2.5 text-xs">
          {/* Inline Options Strip */}
          <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
            <div className="flex flex-wrap items-center gap-2">
              <div className="inline-flex rounded-md border border-border bg-background p-0.5">
                <button
                  type="button"
                  onClick={() => setInstallMode("install")}
                  className={cn(
                    "inline-flex items-center gap-1 rounded px-2 py-0.5 transition-colors",
                    installMode === "install"
                      ? "bg-primary/15 text-primary font-medium"
                      : "text-muted-foreground hover:text-foreground"
                  )}
                >
                  <Download className="h-3 w-3" />
                  <span>{t("resolve.modeInstall")}</span>
                </button>
                <button
                  type="button"
                  onClick={() => setInstallMode("activate")}
                  className={cn(
                    "inline-flex items-center gap-1 rounded px-2 py-0.5 transition-colors",
                    installMode === "activate"
                      ? "bg-primary/15 text-primary font-medium"
                      : "text-muted-foreground hover:text-foreground"
                  )}
                >
                  <Sparkles className="h-3 w-3" />
                  <span>{t("resolve.modeActivate")}</span>
                </button>
              </div>

              <label className="flex items-center gap-1.5 cursor-pointer select-none text-muted-foreground hover:text-foreground">
                <input
                  type="checkbox"
                  checked={syncCloudFirst}
                  onChange={(e) => setSyncCloudFirst(e.target.checked)}
                  className="accent-[hsl(var(--primary))]"
                />
                <span>{t("resolve.syncFirst")}</span>
              </label>
            </div>

            <div className="flex items-center gap-2.5">
              <label className="flex items-center gap-1.5 text-muted-foreground">
                <span>{t("package.shortDir")}</span>
                <input
                  type="text"
                  value={packageFolderName}
                  onChange={(e) => setPackageFolderName(e.target.value)}
                  placeholder="Fonts"
                  className="h-6 w-20 rounded border border-border bg-background px-1.5 font-mono text-[11px] text-foreground focus:border-primary focus:outline-none"
                />
              </label>

              <label
                title={t("package.skipRestricted")}
                className="flex items-center gap-1 cursor-pointer select-none text-muted-foreground hover:text-foreground"
              >
                <input
                  type="checkbox"
                  checked={skipRestricted}
                  onChange={(e) => setSkipRestricted(e.target.checked)}
                  className="accent-[hsl(var(--primary))]"
                />
                <span>{t("package.skipRestrictedShort")}</span>
              </label>
            </div>
          </div>

          {/* Primary & Secondary Action Buttons */}
          <div className="flex items-center justify-between gap-3">
            <div
              title={destPreviewPath || undefined}
              className="min-w-0 truncate text-[11px] text-muted-foreground"
            >
              {destPreviewPath
                ? t("package.destPreview", { path: destPreviewPath })
                : t("package.destPickHint")}
            </div>

            <div className="flex items-center gap-2 shrink-0">
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={packaging || packageFontNames.length === 0}
                onClick={() => void handlePackageFonts()}
                className="h-8 gap-1.5 text-xs"
              >
                {packaging ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <PackageCheck className="h-3.5 w-3.5" />
                )}
                <span>
                  {packaging
                    ? t("package.running")
                    : t("package.btnRun", { count: packageFontNames.length })}
                </span>
              </Button>

              <Button
                type="button"
                size="sm"
                onClick={handleRun}
                disabled={running || resolveCount === 0}
                className="h-8 gap-1.5 text-xs"
              >
                {running ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <CloudDownload className="h-3.5 w-3.5" />
                )}
                <span>
                  {running
                    ? t("resolve.running")
                    : t("resolve.runBtnCount", { count: resolveCount })}
                </span>
              </Button>
            </div>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
};
