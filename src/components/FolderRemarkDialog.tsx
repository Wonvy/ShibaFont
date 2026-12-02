import React, { useEffect, useRef, useState } from "react";
import { Loader2, Pencil } from "lucide-react";
import type { WatchedFolder } from "../types";
import { useI18n } from "../lib/i18n";
import { Button } from "./ui/button";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "./ui/dialog";

interface FolderRemarkDialogProps {
  folder: WatchedFolder | null;
  onClose: () => void;
  onConfirm: (folder: WatchedFolder, nextName: string) => Promise<void>;
}

export const FolderRemarkDialog: React.FC<FolderRemarkDialogProps> = ({
  folder,
  onClose,
  onConfirm,
}) => {
  const { t } = useI18n();
  const [nameInput, setNameInput] = useState("");
  const [saving, setSaving] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!folder) {
      setNameInput("");
      setSaving(false);
      return;
    }
    setNameInput(folder.name || "");
    setSaving(false);
    const timer = window.setTimeout(() => {
      inputRef.current?.focus();
      inputRef.current?.select();
    }, 30);
    return () => window.clearTimeout(timer);
  }, [folder]);

  if (!folder) return null;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (saving) return;
    setSaving(true);
    try {
      await onConfirm(folder, nameInput);
      onClose();
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog open={Boolean(folder)} onOpenChange={(next) => !next && !saving && onClose()}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2 text-[15px]">
            <Pencil className="h-4 w-4 text-primary" />
            <span>{t("folderRemark.title")}</span>
          </DialogTitle>
        </DialogHeader>

        <form onSubmit={handleSubmit} className="mt-2 space-y-3 text-xs">
          <div className="rounded-lg border border-border bg-card/70 px-3 py-2 space-y-0.5">
            <div className="text-[11px] text-muted-foreground">
              {t("folderRemark.pathLabel")}
            </div>
            <div className="font-mono text-[11.5px] text-foreground truncate" title={folder.path}>
              {folder.path}
            </div>
          </div>

          <div className="space-y-1.5">
            <label className="block text-[11.5px] font-medium text-foreground">
              {t("folderRemark.inputLabel")}
            </label>
            <input
              ref={inputRef}
              type="text"
              value={nameInput}
              disabled={saving}
              onChange={(e) => setNameInput(e.target.value)}
              placeholder={t("folderRemark.placeholder")}
              className="h-8 w-full rounded-md border border-border bg-background px-2.5 text-xs text-foreground placeholder:text-muted-foreground/70 focus:border-primary focus:outline-none"
            />
            <div className="text-[11px] text-muted-foreground">
              {t("folderRemark.hint")}
            </div>
          </div>

          <div className="flex items-center justify-end gap-2 pt-1">
            <Button
              type="button"
              size="sm"
              variant="ghost"
              disabled={saving}
              onClick={onClose}
            >
              {t("common.cancel")}
            </Button>
            <Button type="submit" size="sm" disabled={saving}>
              {saving && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
              <span>{t("common.confirm")}</span>
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
};
