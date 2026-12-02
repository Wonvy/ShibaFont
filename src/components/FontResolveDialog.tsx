import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AlertCircle,
  CheckCircle2,
  CloudDownload,
  Download,
  FileText,
  FileUp,
  FolderOpen,
  FolderOutput,
  Loader2,
  MonitorSmartphone,
  PackageCheck,
  RefreshCw,
  SearchX,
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
  const [inputText, setInputText] = useState("");
  const [docBanner, setDocBanner] = useState<string | null>(null);
  const [extractingDoc, setExtractingDoc] = useState(false);
  const [docDragging, setDocDragging] = useState(false);
  const docInputRef = useRef<HTMLInputElement>(null);

  const [readingActive, setReadingActive] = useState(false);
  const [activeError, setActiveError] = useState<string | null>(null);
  const [activeAppResult, setActiveAppResult] = useState<ActiveAppFontsResult | null>(
    null
  );
  const [activeFilterMode, setActiveFilterMode] = useState<"missing" | "all">("missing");

  const [installMode, setInstallMode] = useState<"install" | "activate">("install");
  const [syncCloudFirst, setSyncCloudFirst] = useState(true);
  const [running, setRunning] = useState(false);
  const [report, setReport] = useState<ResolveFontsReport | null>(null);

  const [packageFolderName, setPackageFolderName] = useState("Fonts");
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
    (res: ActiveAppFontsResult, preferredFilter?: "missing" | "all") => {
      setActiveAppResult(res);
      setActiveError(null);
      setDocBanner(null);
      const nextMode: "missing" | "all" =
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
        setDocBanner(
          t("resolve.docExtracted", {
            name: initialDocName,
            count: initialNames.length,
          })
        );
      }
      return;
    }

    if (justOpened) {
      setActiveError(null);
      setReport(null);
      setPackageReport(null);
      setDocBanner(null);
      if (canReadDirect) {
        void handleReadActiveApp(true);
      }
    }
  }, [open, initialNames, initialDocName, canReadDirect, handleReadActiveApp, t]);

  const handleSwitchFilterMode = (mode: "missing" | "all") => {
    setActiveFilterMode(mode);
    if (!activeAppResult) return;
    const list =
      mode === "missing"
        ? activeAppResult.missingFontNames
        : activeAppResult.allFontNames;
    setInputText(list.join("\n"));
  };

  const handleExtractFile = async (file: File) => {
    setExtractingDoc(true);
    try {
      const res = await extractDocumentFontsFromFile(file);
      setActiveAppResult(null);
      setActiveError(null);
      setPackageReport(null);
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
          applyActiveAppResult(refreshed, activeFilterMode);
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
  const packageFontNames = useMemo(() => {
    if (activeAppResult && activeAppResult.allFontNames.length > 0) {
      return activeAppResult.allFontNames;
    }
    return parseFontNames(inputText);
  }, [activeAppResult, inputText]);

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

  const chipStyle = (entry: ActiveAppFontEntry) => {
    switch (entry.status) {
      case "installed":
        return "border-emerald-500/35 bg-emerald-500/10 text-emerald-500";
      case "missing_matched_local":
        return "border-sky-500/35 bg-sky-500/10 text-sky-500";
      case "missing_matched_cloud":
        return "border-amber-500/35 bg-amber-500/10 text-amber-500";
      default:
        return "border-border bg-muted/70 text-muted-foreground";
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

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-2xl max-h-[88vh] flex flex-col overflow-hidden">
        <DialogHeader className="shrink-0">
          <DialogTitle className="flex items-center gap-2">
            <Wand2 className="h-4 w-4 text-primary" />
            <span>{t("resolve.title")}</span>
          </DialogTitle>
        </DialogHeader>

        <div className="mt-2 flex-1 overflow-y-auto pr-1 space-y-3 text-xs">
          <p className="text-muted-foreground leading-relaxed">
            {t("resolve.desc")}
          </p>
          {publicCatalogReady && (
            <div className="inline-flex items-center gap-1.5 rounded-md border border-emerald-500/35 bg-emerald-500/10 px-2.5 py-1 text-[11px] text-emerald-500">
              <CloudDownload className="h-3.5 w-3.5 shrink-0" />
              <span>{t("resolve.publicSourceReady")}</span>
            </div>
          )}

          {/* Active Open App Direct Reader Card */}
          <div className="rounded-lg border border-border bg-card/80 p-3 space-y-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2 min-w-0">
                <TargetAppIcon kind={effectiveAppKind} />
                <span className="font-medium text-foreground">
                  {t("resolve.activeAppTitle")}
                </span>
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
                  className="h-7 rounded-md border border-border bg-background px-2 text-[11.5px] text-foreground focus:border-primary focus:outline-none"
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
                variant={canReadDirect ? "default" : "outline"}
                disabled={readingActive || !canReadDirect}
                onClick={() => void handleReadActiveApp(false)}
                className="h-7 gap-1.5 text-[11.5px]"
              >
                {readingActive ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : activeAppResult ? (
                  <RefreshCw className="h-3.5 w-3.5" />
                ) : (
                  <MonitorSmartphone className="h-3.5 w-3.5" />
                )}
                <span>
                  {readingActive
                    ? t("resolve.readingActive")
                    : t("resolve.readActiveBtn")}
                </span>
              </Button>
            </div>

            {!canReadDirect && (
              <div className="text-[11px] text-muted-foreground">
                {effectiveAppKind === "unknown"
                  ? t("resolve.activeAppDetecting")
                  : t("resolve.activeAppUnsupported", { app: effectiveAppLabel })}
              </div>
            )}

            {activeError && (
              <div className="flex items-start gap-2 rounded-md border border-amber-500/30 bg-amber-500/10 px-2.5 py-1.5 text-[11px] text-amber-500">
                <AlertCircle className="h-3.5 w-3.5 shrink-0 mt-0.5" />
                <span className="leading-snug">{activeError}</span>
              </div>
            )}

            {activeAppResult && (
              <div className="space-y-2 border-t border-border/70 pt-2">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-1.5 min-w-0 text-[11.5px] font-medium text-foreground">
                    <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-emerald-500" />
                    <span className="truncate">
                      {t("resolve.activeSummary", {
                        app: activeAppResult.appLabel,
                        doc: activeAppResult.documentName,
                        total: activeAppResult.allFontNames.length,
                        missing: activeAppResult.missingFontNames.length,
                      })}
                    </span>
                  </div>

                  <div className="flex items-center gap-1 shrink-0">
                    <button
                      type="button"
                      onClick={() => handleSwitchFilterMode("missing")}
                      className={cn(
                        "rounded px-2 py-0.5 text-[11px] border transition-colors",
                        activeFilterMode === "missing"
                          ? "border-primary/50 bg-primary/15 text-primary font-medium"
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
                        "rounded px-2 py-0.5 text-[11px] border transition-colors",
                        activeFilterMode === "all"
                          ? "border-primary/50 bg-primary/15 text-primary font-medium"
                          : "border-border bg-background text-muted-foreground hover:text-foreground"
                      )}
                    >
                      {t("resolve.filterAllFonts", {
                        count: activeAppResult.allFontNames.length,
                      })}
                    </button>
                  </div>
                </div>

                <div className="text-[11px] text-muted-foreground truncate">
                  {activeAppResult.projectDir
                    ? t("resolve.activeProjectDir", {
                        dir: activeAppResult.projectDir,
                      })
                    : t("resolve.activeUnsaved")}
                </div>

                {activeAppResult.fonts.length > 0 && (
                  <div className="max-h-24 overflow-y-auto flex flex-wrap gap-1.5 pr-1">
                    {activeAppResult.fonts.map((f, idx) => (
                      <span
                        key={`${f.name}-${idx}`}
                        title={
                          f.matchedDisplayName
                            ? `${f.name} → ${f.matchedDisplayName} (${chipStatusHint(f)})`
                            : `${f.name} (${chipStatusHint(f)})`
                        }
                        className={cn(
                          "inline-flex items-center gap-1 rounded border px-1.5 py-0.5 text-[10.5px] font-mono",
                          chipStyle(f)
                        )}
                      >
                        <span className="max-w-[180px] truncate">{f.name}</span>
                        <span className="opacity-75 text-[9.5px]">
                          · {chipStatusHint(f)}
                        </span>
                      </span>
                    ))}
                  </div>
                )}

                {activeAppResult.missingFontNames.length === 0 &&
                  activeAppResult.allFontNames.length > 0 && (
                    <div className="text-[11px] text-emerald-500">
                      {t("resolve.allInstalledHint")}
                    </div>
                  )}
              </div>
            )}
          </div>

          {/* Design document drop / picker */}
          <div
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
            className={cn(
              "flex items-center justify-between gap-3 rounded-lg border border-dashed px-3 py-2 transition-colors",
              docDragging
                ? "border-primary bg-primary/10"
                : "border-border bg-surface/50 hover:border-primary/40"
            )}
          >
            <div className="flex items-center gap-2.5 min-w-0">
              <div className="h-7 w-7 rounded-md bg-primary/12 text-primary flex items-center justify-center shrink-0">
                {extractingDoc ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <FileUp className="h-3.5 w-3.5" />
                )}
              </div>
              <div className="min-w-0">
                <div className="font-medium text-foreground truncate">
                  {t("resolve.dropDocTitle")}
                </div>
                <div className="text-[11px] text-muted-foreground truncate">
                  {t("resolve.dropDocHint")}
                </div>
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
              className="shrink-0 h-7 text-[11px]"
            >
              {t("resolve.pickDocBtn")}
            </Button>
          </div>

          {docBanner && (
            <div className="flex items-center gap-2 rounded-md border border-primary/30 bg-primary/10 px-2.5 py-1.5 text-[11px] text-primary">
              <FileText className="h-3.5 w-3.5 shrink-0" />
              <span className="truncate">{docBanner}</span>
            </div>
          )}

          <div className="space-y-1.5">
            <div className="flex items-center justify-between">
              <span className="font-medium text-foreground">
                {t("resolve.inputLabel")}
              </span>
              <button
                type="button"
                onClick={() => setInputText(SAMPLE_NAMES)}
                className="text-[11px] text-primary hover:underline"
              >
                {t("resolve.fillSample")}
              </button>
            </div>
            <textarea
              rows={3}
              value={inputText}
              onChange={(e) => setInputText(e.target.value)}
              placeholder={t("resolve.placeholder")}
              className="w-full rounded-md border border-border bg-background p-2.5 font-mono text-xs text-foreground placeholder:text-muted-foreground/70 focus:border-primary focus:outline-none"
            />
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border bg-card p-2.5">
            <div className="flex items-center gap-2">
              <span className="text-muted-foreground">{t("resolve.modeLabel")}</span>
              <button
                type="button"
                onClick={() => setInstallMode("install")}
                className={cn(
                  "inline-flex items-center gap-1 rounded px-2 py-1 border transition-colors",
                  installMode === "install"
                    ? "border-primary/50 bg-primary/15 text-primary font-medium"
                    : "border-border bg-background text-muted-foreground hover:text-foreground"
                )}
              >
                <Download className="h-3 w-3" />
                <span>{t("resolve.modeInstall")}</span>
              </button>
              <button
                type="button"
                onClick={() => setInstallMode("activate")}
                className={cn(
                  "inline-flex items-center gap-1 rounded px-2 py-1 border transition-colors",
                  installMode === "activate"
                    ? "border-primary/50 bg-primary/15 text-primary font-medium"
                    : "border-border bg-background text-muted-foreground hover:text-foreground"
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

          <div className="flex items-center justify-end gap-2">
            <Button variant="ghost" size="sm" onClick={() => onOpenChange(false)}>
              {t("common.close")}
            </Button>
            <Button size="sm" onClick={handleRun} disabled={running}>
              {running ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <CloudDownload className="h-3.5 w-3.5" />
              )}
              <span>{running ? t("resolve.running") : t("resolve.runBtn")}</span>
            </Button>
          </div>

          {/* Package Project Fonts Card */}
          <div className="rounded-lg border border-border bg-card/75 p-3 space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-1.5 font-medium text-foreground">
                <FolderOutput className="h-3.5 w-3.5 text-primary" />
                <span>{t("package.title")}</span>
              </div>
              <div className="flex items-center gap-1.5">
                <span className="text-[11px] text-muted-foreground">
                  {t("package.folderNameLabel")}
                </span>
                <input
                  type="text"
                  value={packageFolderName}
                  onChange={(e) => setPackageFolderName(e.target.value)}
                  placeholder="Fonts"
                  className="h-7 w-28 rounded-md border border-border bg-background px-2 font-mono text-[11px] text-foreground focus:border-primary focus:outline-none"
                />
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={packaging || packageFontNames.length === 0}
                  onClick={() => void handlePackageFonts()}
                  className="h-7 gap-1.5 text-[11.5px]"
                >
                  {packaging ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <PackageCheck className="h-3.5 w-3.5" />
                  )}
                  <span>
                    {packaging
                      ? t("package.running")
                      : effectiveProjectDir
                        ? t("package.btnRun", { count: packageFontNames.length })
                        : t("package.btnPickAndRun", {
                            count: packageFontNames.length,
                          })}
                  </span>
                </Button>
              </div>
            </div>

            <div className="text-[11px] text-muted-foreground truncate">
              {effectiveProjectDir
                ? t("package.destPreview", {
                    path: joinDir(
                      effectiveProjectDir,
                      packageFolderName || "Fonts"
                    ),
                  })
                : t("package.destPickHint")}
            </div>

            {packageReport && (
              <div className="space-y-1.5 rounded-md border border-emerald-500/35 bg-emerald-500/10 px-2.5 py-2 text-[11px]">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-1.5 min-w-0 text-emerald-500 font-medium">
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
                  <div className="text-amber-500">
                    {t("package.missingNote", {
                      count: packageReport.missingNames.length,
                      names: packageReport.missingNames.join(", "),
                    })}
                  </div>
                )}
              </div>
            )}
          </div>

          {report && (
            <div className="space-y-2 border-t border-border pt-3">
              <div className="flex items-center justify-between text-[11px] text-muted-foreground">
                <span>
                  {t("resolve.doneSummary", {
                    matched: report.matched,
                    total: report.total,
                    installed: report.installedOrActivated,
                  })}
                </span>
                <span>
                  ↓ {report.downloaded} · ✕ {report.notFound}
                </span>
              </div>

              <div className="max-h-52 overflow-y-auto space-y-1.5 pr-1">
                {report.items.map((item, idx) => (
                  <div
                    key={`${item.requestedName}-${idx}`}
                    onClick={() => {
                      if (item.font && onSelectFont) {
                        onSelectFont(item.font);
                      }
                    }}
                    className={cn(
                      "rounded-md border border-border bg-card px-3 py-2 space-y-1 transition-colors",
                      item.font && onSelectFont ? "cursor-pointer hover:border-primary/40" : ""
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
      </DialogContent>
    </Dialog>
  );
};
