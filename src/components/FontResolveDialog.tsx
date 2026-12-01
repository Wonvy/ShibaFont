import React, { useEffect, useRef, useState } from "react";
import {
  CheckCircle2,
  CloudDownload,
  Download,
  FileText,
  FileUp,
  Loader2,
  SearchX,
  Sparkles,
  Wand2,
} from "lucide-react";
import type { FontRecord, ResolveFontsReport } from "../types";
import { extractDocumentFontsFromFile, resolveAndInstallFonts } from "../lib/tauri";
import { useI18n } from "../lib/i18n";
import { cn } from "../lib/utils";
import { Button } from "./ui/button";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "./ui/dialog";

interface FontResolveDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  initialNames?: string[];
  initialDocName?: string | null;
  onResolved: (report: ResolveFontsReport) => Promise<void> | void;
  onSelectFont?: (font: FontRecord) => void;
  onNotify: (msg: string) => void;
}

const SAMPLE_NAMES = `SourceHanSansCN-Bold
Alibaba PuHuiTi 2.0
FZXiaoBiaoSong-B05S
Inter`;

export const FontResolveDialog: React.FC<FontResolveDialogProps> = ({
  open,
  onOpenChange,
  initialNames,
  initialDocName,
  onResolved,
  onSelectFont,
  onNotify,
}) => {
  const { t } = useI18n();
  const [inputText, setInputText] = useState("");
  const [docBanner, setDocBanner] = useState<string | null>(null);
  const [extractingDoc, setExtractingDoc] = useState(false);
  const [docDragging, setDocDragging] = useState(false);
  const docInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (open && initialNames && initialNames.length > 0) {
      setInputText(initialNames.join("\n"));
      if (initialDocName) {
        setDocBanner(
          t("resolve.docExtracted", {
            name: initialDocName,
            count: initialNames.length,
          })
        );
      }
    }
  }, [open, initialNames, initialDocName, t]);

  const handleExtractFile = async (file: File) => {
    setExtractingDoc(true);
    try {
      const res = await extractDocumentFontsFromFile(file);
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
  const [installMode, setInstallMode] = useState<"install" | "activate">("install");
  const [syncCloudFirst, setSyncCloudFirst] = useState(true);
  const [running, setRunning] = useState(false);
  const [report, setReport] = useState<ResolveFontsReport | null>(null);

  const parseNames = (raw: string): string[] => {
    return raw
      .split(/[\r\n,;，；]+/)
      .map((s) => s.trim())
      .filter(Boolean);
  };

  const handleRun = async () => {
    const names = parseNames(inputText);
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

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-2xl">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <Wand2 className="h-4 w-4 text-primary" />
            <span>{t("resolve.title")}</span>
          </DialogTitle>
        </DialogHeader>

        <div className="mt-2 space-y-3 text-xs">
          <p className="text-muted-foreground leading-relaxed">
            {t("resolve.desc")}
          </p>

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
              "flex items-center justify-between gap-3 rounded-lg border border-dashed px-3 py-2.5 transition-colors",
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
              rows={4}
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

              <div className="max-h-56 overflow-y-auto space-y-1.5 pr-1">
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
