import React, { useEffect, useMemo, useRef, useState } from "react";
import { Loader2, Pencil } from "lucide-react";
import type { FontRecord } from "../types";
import { useI18n } from "../lib/i18n";
import { Button } from "./ui/button";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "./ui/dialog";

interface FontRenameDialogProps {
  font: FontRecord | null;
  onClose: () => void;
  onConfirm: (font: FontRecord, newName: string) => Promise<void>;
}

function cleanFileStemClient(raw: string, ext: string): string {
  let s = raw.trim();
  if (ext) {
    const suffix = `.${ext.replace(/^\./, "")}`;
    if (s.length > suffix.length && s.toLowerCase().endsWith(suffix.toLowerCase())) {
      s = s.slice(0, s.length - suffix.length);
    }
  }
  return s
    .replace(/[<>:"/\\|?*\x00-\x1f]/g, "-")
    .replace(/\s+/g, " ")
    .replace(/^[ .]+|[ .]+$/g, "");
}

function appendSubfamilyIfUseful(base: string, subfamily?: string): string {
  const cleanBase = base.trim();
  const sub = (subfamily || "").trim();
  if (!cleanBase || !sub) return cleanBase;
  const subLower = sub.toLowerCase();
  if (subLower === "regular" || sub === "常规" || sub === "标准") {
    return cleanBase;
  }
  if (cleanBase.toLowerCase().includes(subLower)) {
    return cleanBase;
  }
  return `${cleanBase}-${sub}`;
}

export function suggestFontFileStem(font: FontRecord): string {
  const base = font.familyZh?.trim() || font.displayName.trim() || font.familyEn.trim();
  const combined = appendSubfamilyIfUseful(base, font.subfamily);
  return cleanFileStemClient(combined, font.fileExt) || cleanFileStemClient(font.fileName, font.fileExt);
}

export const FontRenameDialog: React.FC<FontRenameDialogProps> = ({
  font,
  onClose,
  onConfirm,
}) => {
  const { t } = useI18n();
  const [nameInput, setNameInput] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!font) {
      setNameInput("");
      setErrorMsg(null);
      setSubmitting(false);
      return;
    }
    setNameInput(suggestFontFileStem(font));
    setErrorMsg(null);
    setSubmitting(false);
    const timer = window.setTimeout(() => {
      inputRef.current?.focus();
      inputRef.current?.select();
    }, 30);
    return () => window.clearTimeout(timer);
  }, [font]);

  const ext = font?.fileExt || "";

  const presets = useMemo(() => {
    if (!font) return [];
    const rawCandidates: Array<{ label: string; stem: string }> = [
      {
        label: t("rename.presetFontName"),
        stem: suggestFontFileStem(font),
      },
      {
        label: t("rename.presetFullName"),
        stem: cleanFileStemClient(font.fullName || "", ext),
      },
      {
        label: t("rename.presetEnglish"),
        stem: cleanFileStemClient(
          appendSubfamilyIfUseful(font.familyEn || "", font.subfamily),
          ext
        ),
      },
      {
        label: t("rename.presetPostScript"),
        stem: cleanFileStemClient(font.postscriptName || "", ext),
      },
    ];
    const seen = new Set<string>();
    const out: Array<{ label: string; stem: string }> = [];
    for (const item of rawCandidates) {
      if (!item.stem) continue;
      const key = item.stem.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(item);
    }
    return out;
  }, [font, ext, t]);

  if (!font) return null;

  const cleanedPreviewStem = cleanFileStemClient(nameInput, ext);
  const previewFileName = cleanedPreviewStem
    ? ext
      ? `${cleanedPreviewStem}.${ext}`
      : cleanedPreviewStem
    : "";

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!cleanedPreviewStem || submitting) return;
    setSubmitting(true);
    setErrorMsg(null);
    try {
      await onConfirm(font, nameInput);
      onClose();
    } catch (err) {
      setErrorMsg(String(err instanceof Error ? err.message : err));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Dialog open={Boolean(font)} onOpenChange={(next) => !next && !submitting && onClose()}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2 text-[15px]">
            <Pencil className="h-4 w-4 text-primary" />
            <span>{t("rename.title")}</span>
          </DialogTitle>
        </DialogHeader>

        <form onSubmit={handleSubmit} className="mt-2 space-y-3 text-xs">
          <div className="rounded-lg border border-border bg-card/70 px-3 py-2 space-y-0.5">
            <div className="text-[11px] text-muted-foreground">
              {t("rename.currentFile")}
            </div>
            <div className="font-mono text-[12px] text-foreground truncate" title={font.filePath}>
              {font.fileName}
            </div>
          </div>

          <div className="space-y-1.5">
            <label className="block text-[11.5px] font-medium text-foreground">
              {t("rename.newNameLabel", { ext: ext || "ttf" })}
            </label>
            <input
              ref={inputRef}
              type="text"
              value={nameInput}
              disabled={submitting}
              onChange={(e) => setNameInput(e.target.value)}
              className="h-8 w-full rounded-md border border-border bg-background px-2.5 text-xs text-foreground focus:border-primary focus:outline-none"
            />
            {previewFileName && (
              <div className="text-[11px] text-muted-foreground font-mono truncate">
                {t("rename.preview", { name: previewFileName })}
              </div>
            )}
          </div>

          {presets.length > 0 && (
            <div className="space-y-1">
              <div className="text-[11px] text-muted-foreground">
                {t("rename.presetsLabel")}
              </div>
              <div className="flex flex-wrap gap-1.5">
                {presets.map((p) => (
                  <button
                    key={p.label}
                    type="button"
                    onClick={() => {
                      setNameInput(p.stem);
                      inputRef.current?.focus();
                    }}
                    title={p.stem}
                    className="rounded-md border border-border bg-card px-2 py-1 text-[11px] text-foreground transition-colors hover:border-primary/50 hover:bg-accent"
                  >
                    {p.label}
                  </button>
                ))}
              </div>
            </div>
          )}

          {errorMsg && (
            <div className="rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-[11.5px] text-destructive">
              {errorMsg}
            </div>
          )}

          <div className="flex items-center justify-end gap-2 pt-1">
            <Button
              type="button"
              size="sm"
              variant="ghost"
              disabled={submitting}
              onClick={onClose}
            >
              {t("common.cancel")}
            </Button>
            <Button
              type="submit"
              size="sm"
              disabled={submitting || !cleanedPreviewStem}
            >
              {submitting && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
              <span>{submitting ? t("rename.renaming") : t("rename.confirm")}</span>
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
};
