import React, { useEffect, useState } from "react";
import { ExternalLink, FileCheck2, Loader2, Lock } from "lucide-react";
import type { LicenseEvidence } from "../types";
import { LICENSE_KIND_PRESETS, LICENSE_SCOPES, guessLicenseKind } from "../lib/licenseEvidence";
import { useI18n } from "../lib/i18n";
import { cn } from "../lib/utils";
import { Button } from "./ui/button";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "./ui/dialog";

export interface EvidenceTarget {
  familyKey: string;
  displayName: string;
  fontIds: string[];
  evidence: LicenseEvidence | null;
  /** ISO date (yyyy-mm-dd) or null — stored on the fonts, not in the evidence row. */
  expiresAt: string | null;
}

interface LicenseEvidenceDialogProps {
  target: EvidenceTarget | null;
  onClose: () => void;
  onSave: (evidence: LicenseEvidence, expiresAt: string | null, expiryChanged: boolean) => Promise<void>;
}

export const LicenseEvidenceDialog: React.FC<LicenseEvidenceDialogProps> = ({
  target,
  onClose,
  onSave,
}) => {
  const { t } = useI18n();
  const [url, setUrl] = useState("");
  const [kind, setKind] = useState("");
  const [proof, setProof] = useState("");
  const [scopes, setScopes] = useState<string[]>([]);
  const [expires, setExpires] = useState("");
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!target) return;
    setUrl(target.evidence?.licenseUrl || "");
    setKind(target.evidence?.licenseKind || "");
    setProof(target.evidence?.proof || "");
    setScopes(target.evidence?.scopes || []);
    setExpires(target.expiresAt ? target.expiresAt.slice(0, 10) : "");
    setSaving(false);
  }, [target]);

  if (!target) return null;

  const urlValid = !url.trim() || /^https?:\/\/\S+$/i.test(url.trim());
  const inputCls =
    "h-8 w-full rounded-lg border border-border bg-background px-2.5 text-xs text-foreground placeholder:text-muted-foreground/60 focus:border-primary focus:outline-none";

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (saving || !urlValid) return;
    setSaving(true);
    try {
      const prev = target.expiresAt ? target.expiresAt.slice(0, 10) : "";
      await onSave(
        {
          familyKey: target.familyKey,
          licenseUrl: url.trim(),
          licenseKind: kind.trim(),
          proof: proof.trim(),
          scopes,
          updatedAt: 0,
        },
        expires || null,
        expires !== prev
      );
      onClose();
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog open onOpenChange={(next) => !next && !saving && onClose()}>
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2 text-[15px]">
            <FileCheck2 className="h-4 w-4 text-primary" />
            <span className="truncate">{t("evidence.title", { name: target.displayName })}</span>
          </DialogTitle>
          <p className="text-[12px] text-muted-foreground">{t("evidence.desc")}</p>
        </DialogHeader>

        <form onSubmit={submit} className="mt-1 space-y-3 text-xs">
          <label className="block space-y-1">
            <span className="text-[12px] font-medium text-foreground">{t("evidence.kind")}</span>
            <input
              list="shibafont-license-kinds"
              value={kind}
              onChange={(e) => setKind(e.target.value)}
              placeholder={t("evidence.kindPlaceholder")}
              className={inputCls}
            />
            <datalist id="shibafont-license-kinds">
              {LICENSE_KIND_PRESETS.map((k) => (
                <option key={k} value={k} />
              ))}
            </datalist>
          </label>

          <label className="block space-y-1">
            <span className="text-[12px] font-medium text-foreground">{t("evidence.url")}</span>
            <div className="flex items-center gap-1.5">
              <input
                value={url}
                onChange={(e) => {
                  const next = e.target.value;
                  setUrl(next);
                  if (!kind.trim()) {
                    const guess = guessLicenseKind(next);
                    if (guess) setKind(guess);
                  }
                }}
                placeholder="https://"
                className={cn(inputCls, !urlValid && "border-amber-500")}
              />
              <a
                href={urlValid && url.trim() ? url.trim() : undefined}
                target="_blank"
                rel="noreferrer"
                aria-disabled={!urlValid || !url.trim()}
                title={t("evidence.openUrl")}
                className={cn(
                  "inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-border text-muted-foreground transition-colors",
                  urlValid && url.trim()
                    ? "hover:bg-accent hover:text-foreground"
                    : "pointer-events-none opacity-40"
                )}
              >
                <ExternalLink className="h-3.5 w-3.5" />
              </a>
            </div>
            {!urlValid && (
              <span className="text-[11.5px] text-amber-600 dark:text-amber-400">
                {t("evidence.urlInvalid")}
              </span>
            )}
          </label>

          <div className="space-y-1.5">
            <span className="text-[12px] font-medium text-foreground">{t("evidence.scopes")}</span>
            <div className="flex flex-wrap gap-1.5">
              {LICENSE_SCOPES.map((sc) => {
                const on = scopes.includes(sc);
                return (
                  <button
                    key={sc}
                    type="button"
                    aria-pressed={on}
                    onClick={() =>
                      setScopes((prev) => (on ? prev.filter((x) => x !== sc) : [...prev, sc]))
                    }
                    className={cn(
                      "h-7 rounded-lg border px-2.5 text-[12px] transition-colors",
                      on
                        ? "border-primary/45 bg-primary/12 font-medium text-primary"
                        : "border-border bg-background text-muted-foreground hover:text-foreground"
                    )}
                  >
                    {t(`evidence.scope.${sc}`)}
                  </button>
                );
              })}
            </div>
            <span className="block text-[11.5px] text-muted-foreground">{t("evidence.scopesHint")}</span>
          </div>

          <div className="grid grid-cols-2 gap-2.5">
            <label className="block space-y-1">
              <span className="text-[12px] font-medium text-foreground">{t("evidence.expires")}</span>
              <input
                type="date"
                value={expires}
                onChange={(e) => setExpires(e.target.value)}
                className={inputCls}
              />
            </label>
            <label className="block space-y-1">
              <span className="flex items-center gap-1 text-[12px] font-medium text-foreground">
                {t("evidence.proof")}
                <Lock className="h-3 w-3 text-muted-foreground" aria-label={t("evidence.proofPrivate")} />
              </span>
              <input
                value={proof}
                onChange={(e) => setProof(e.target.value)}
                placeholder={t("evidence.proofPlaceholder")}
                title={t("evidence.proofPrivate")}
                className={inputCls}
              />
            </label>
          </div>

          <div className="flex items-center justify-end gap-2 pt-1">
            <Button type="button" size="sm" variant="ghost" disabled={saving} onClick={onClose}>
              {t("common.cancel")}
            </Button>
            <Button type="submit" size="sm" disabled={saving || !urlValid}>
              {saving && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
              <span>{t("common.save")}</span>
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
};
