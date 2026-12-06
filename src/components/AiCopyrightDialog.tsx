import React, { useCallback, useEffect, useState } from "react";
import {
  AlertCircle,
  CheckCircle2,
  Loader2,
  RefreshCw,
  Settings,
  ShieldCheck,
  Sparkles,
} from "lucide-react";
import type { AiConfig, FontRecord, LicenseTier } from "../types";
import {
  checkFontsCopyrightWithAI,
  isAiConfigured,
  type AiFontLicenseResult,
} from "../lib/ai";
import { styleLabel } from "../lib/fontClassifier";
import { useI18n } from "../lib/i18n";
import { cn } from "../lib/utils";
import { Button } from "./ui/button";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "./ui/dialog";

interface AiCopyrightDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  fonts: FontRecord[];
  aiConfig: AiConfig;
  onOpenAiSettings: () => void;
  onApplyResults: (
    results: AiFontLicenseResult[],
    applyToFamily: boolean,
    asManual?: boolean
  ) => Promise<void>;
}

export const AiCopyrightDialog: React.FC<AiCopyrightDialogProps> = ({
  open,
  onOpenChange,
  fonts,
  aiConfig,
  onOpenAiSettings,
  onApplyResults,
}) => {
  const { t } = useI18n();
  const [running, setRunning] = useState(false);
  const [saving, setSaving] = useState(false);
  const [progress, setProgress] = useState<{ done: number; total: number }>({
    done: 0,
    total: 0,
  });
  const [results, setResults] = useState<AiFontLicenseResult[]>([]);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [recorded, setRecorded] = useState(false);

  const aiReady = isAiConfigured(aiConfig);

  const runCheck = useCallback(async () => {
    if (!aiReady || fonts.length === 0) return;
    setRunning(true);
    setErrorMsg(null);
    setRecorded(false);
    setResults([]);
    setProgress({ done: 0, total: fonts.length });
    try {
      const out = await checkFontsCopyrightWithAI(fonts, aiConfig, (done, total) => {
        setProgress({ done, total });
      });
      setResults(out);
      if (out.length > 0) {
        setSaving(true);
        try {
          await onApplyResults(out, true, false);
          setRecorded(true);
        } finally {
          setSaving(false);
        }
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setRunning(false);
    }
  }, [aiReady, aiConfig, fonts, onApplyResults]);

  useEffect(() => {
    if (open && aiReady && fonts.length > 0) {
      void runCheck();
    } else if (!open) {
      setResults([]);
      setErrorMsg(null);
      setRecorded(false);
    }
  }, [open, aiReady, fonts, runCheck]);

  const tierBadge = (tier: LicenseTier) => {
    switch (tier) {
      case "open_source":
        return {
          label: t("license.openSource"),
          cls: "border-emerald-500/40 bg-emerald-500/15 text-emerald-600 dark:text-emerald-400",
        };
      case "free_commercial":
        return {
          label: t("license.freeCommercial"),
          cls: "border-emerald-500/40 bg-emerald-500/15 text-emerald-600 dark:text-emerald-400",
        };
      case "purchased":
        return {
          label: t("license.purchased"),
          cls: "border-sky-500/40 bg-sky-500/15 text-sky-600 dark:text-sky-400",
        };
      case "system":
        return {
          label: t("license.system"),
          cls: "border-teal-500/40 bg-teal-500/15 text-teal-600 dark:text-teal-400",
        };
      case "restricted":
        return {
          label: t("license.restricted"),
          cls: "border-rose-500/40 bg-rose-500/15 text-rose-600 dark:text-rose-400",
        };
      default:
        return {
          label: t("license.check"),
          cls: "border-amber-500/40 bg-amber-500/15 text-amber-700 dark:text-amber-400",
        };
    }
  };

  return (
    <Dialog open={open} onOpenChange={(next) => !running && onOpenChange(next)}>
      <DialogContent className="max-w-2xl max-h-[85vh] flex flex-col overflow-hidden">
        <DialogHeader className="shrink-0">
          <DialogTitle className="flex items-center gap-2 text-[15px]">
            <Sparkles className="h-4 w-4 text-primary" />
            <span>{t("aiCheck.title", { count: fonts.length })}</span>
          </DialogTitle>
        </DialogHeader>

        <div className="mt-2 flex-1 overflow-y-auto pr-1 space-y-3 text-xs">
          {!aiReady ? (
            <div className="flex flex-col items-center justify-center gap-3 rounded-xl border border-dashed border-border bg-card/60 px-5 py-8 text-center">
              <Sparkles className="h-7 w-7 text-primary/70" />
              <div className="space-y-1 max-w-sm">
                <div className="font-medium text-foreground">
                  {t("aiCheck.notConfiguredTitle")}
                </div>
                <p className="text-[12px] leading-relaxed text-muted-foreground">
                  {t("aiCheck.notConfiguredDesc")}
                </p>
              </div>
              <Button
                type="button"
                size="sm"
                onClick={() => {
                  onOpenChange(false);
                  onOpenAiSettings();
                }}
              >
                <Settings className="h-3.5 w-3.5" />
                <span>{t("aiCheck.goSettings")}</span>
              </Button>
            </div>
          ) : (
            <>
              {running && (
                <div className="flex items-center justify-between gap-3 rounded-lg border border-primary/30 bg-primary/10 px-3 py-2.5 text-primary">
                  <div className="flex items-center gap-2">
                    <Loader2 className="h-4 w-4 animate-spin shrink-0" />
                    <span>
                      {t("aiCheck.running", {
                        done: progress.done,
                        total: progress.total,
                        model: aiConfig.model || "-",
                      })}
                    </span>
                  </div>
                </div>
              )}

              {errorMsg && (
                <div className="flex items-start gap-2 rounded-lg border border-destructive/40 bg-destructive/10 px-3 py-2.5 text-destructive">
                  <AlertCircle className="h-4 w-4 shrink-0 mt-0.5" />
                  <div className="flex-1 space-y-1">
                    <div>{errorMsg}</div>
                    <button
                      type="button"
                      onClick={() => {
                        onOpenChange(false);
                        onOpenAiSettings();
                      }}
                      className="text-[12px] underline"
                    >
                      {t("aiCheck.goSettings")}
                    </button>
                  </div>
                </div>
              )}

              {recorded && results.length > 0 && (
                <div className="flex items-center justify-between gap-2 rounded-lg border border-violet-500/35 bg-violet-500/10 px-3 py-2 text-[12px] text-violet-600 dark:text-violet-400">
                  <div className="flex items-center gap-1.5 font-medium">
                    <CheckCircle2 className="h-3.5 w-3.5 shrink-0" />
                    <span>{t("aiCheck.recordedAiNotice", { count: results.length })}</span>
                  </div>
                  <span className="text-[12px] opacity-80">
                    {t("aiCheck.recordedHint")}
                  </span>
                </div>
              )}

              {results.length > 0 && (
                <div className="space-y-2">
                  {results.map((item) => {
                    const badge = tierBadge(item.licenseTier);
                    const styleText = item.styleCategory
                      ? styleLabel(item.styleCategory, t)
                      : undefined;
                    return (
                      <div
                        key={item.fontId}
                        className="rounded-lg border border-border bg-card/80 p-3 space-y-1.5"
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="flex flex-wrap items-center gap-1.5 min-w-0">
                            <span className="font-medium text-foreground truncate">
                              {item.fontName}
                            </span>
                            {item.familyFontIds.length > 1 && (
                              <span className="rounded bg-muted px-1.5 py-px font-mono text-[11px] text-muted-foreground">
                                ×{item.familyFontIds.length}
                              </span>
                            )}
                            {item.brand && item.brand !== "-" && (
                              <span className="rounded border border-border bg-background px-1.5 py-px text-[12px] text-muted-foreground">
                                {item.brand}
                              </span>
                            )}
                            {styleText && (
                              <span className="rounded border border-primary/30 bg-primary/10 px-1.5 py-px text-[11px] text-primary">
                                {styleText}
                              </span>
                            )}
                            {item.tags.map((tg) => (
                              <span
                                key={tg}
                                className="rounded bg-surface px-1.5 py-px text-[11px] text-muted-foreground"
                              >
                                {tg}
                              </span>
                            ))}
                          </div>

                          <div className="flex items-center gap-1.5 shrink-0">
                            <span
                              className={cn(
                                "rounded border px-1.5 py-0.5 text-[12px] font-medium",
                                badge.cls
                              )}
                            >
                              {badge.label}
                            </span>
                            <Button
                              type="button"
                              size="sm"
                              variant="ghost"
                              disabled={saving}
                              onClick={async () => {
                                setSaving(true);
                                try {
                                  await onApplyResults([item], true, true);
                                } finally {
                                  setSaving(false);
                                }
                              }}
                              className="h-6 px-2 text-[12px] text-emerald-600 dark:text-emerald-400"
                            >
                              {t("curator.verifyBtn")}
                            </Button>
                          </div>
                        </div>

                        <div className="text-[12px] text-muted-foreground leading-relaxed">
                          <span className="font-medium text-foreground/90">
                            {item.commercialAllowed}
                          </span>
                          {item.summary ? ` — ${item.summary}` : ""}
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </>
          )}
        </div>

        <div className="mt-3 flex shrink-0 items-center justify-between gap-2 border-t border-border pt-3 text-xs">
          <Button
            type="button"
            size="sm"
            variant="ghost"
            onClick={() => {
              onOpenChange(false);
              onOpenAiSettings();
            }}
            className="text-muted-foreground"
          >
            <Settings className="h-3.5 w-3.5" />
            <span>{t("aiCheck.configBtn")}</span>
          </Button>

          <div className="flex items-center gap-2">
            {aiReady && results.length > 0 && (
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={running || saving}
                onClick={async () => {
                  setSaving(true);
                  try {
                    await onApplyResults(results, true, true);
                  } finally {
                    setSaving(false);
                  }
                }}
              >
                <ShieldCheck className="h-3.5 w-3.5 text-emerald-500" />
                <span>{t("aiCheck.approveAllManual")}</span>
              </Button>
            )}
            {aiReady && (
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={running}
                onClick={() => void runCheck()}
              >
                <RefreshCw className={cn("h-3.5 w-3.5", running && "animate-spin")} />
                <span>{t("aiCheck.recheck")}</span>
              </Button>
            )}
            <Button
              type="button"
              size="sm"
              disabled={running}
              onClick={() => onOpenChange(false)}
            >
              {t("common.close")}
            </Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
};
