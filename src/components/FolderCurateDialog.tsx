import React, { useEffect, useState } from "react";
import { Fingerprint, FolderCog, Loader2, ShieldAlert } from "lucide-react";
import type { WatchedFolder } from "../types";
import {
  BRAND_CATEGORIES,
  BRAND_LABEL_KEYS,
  isCustomStyle,
  styleLabel,
} from "../lib/fontClassifier";
import { useStyleOptions } from "../lib/customStyles";
import { useI18n } from "../lib/i18n";
import { Button } from "./ui/button";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "./ui/dialog";

interface FolderCurateDialogProps {
  folder: WatchedFolder | null;
  curatorMode?: boolean;
  onClose: () => void;
  onSave: (
    folderId: string,
    opts: {
      defaultLicenseTier?: string | null;
      clearDefaultLicense?: boolean;
      metadataOnly?: boolean;
      defaultStyle?: string | null;
      clearDefaultStyle?: boolean;
      defaultBrand?: string | null;
      clearDefaultBrand?: boolean;
      defaultTags?: string[];
      applyToExisting?: boolean;
    }
  ) => Promise<void>;
}

export const FolderCurateDialog: React.FC<FolderCurateDialogProps> = ({
  folder,
  curatorMode = false,
  onClose,
  onSave,
}) => {
  const { t } = useI18n();
  const styleOptions = useStyleOptions();
  const [metadataOnly, setMetadataOnly] = useState(false);
  const [licenseTier, setLicenseTier] = useState("");
  const [styleVal, setStyleVal] = useState("");
  const [brandVal, setBrandVal] = useState("");
  const [tagsText, setTagsText] = useState("");
  const [applyToExisting, setApplyToExisting] = useState(true);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!folder) return;
    setMetadataOnly(Boolean(folder.metadataOnly));
    setLicenseTier(folder.defaultLicenseTier || "");
    setStyleVal(isCustomStyle(folder.defaultStyle) ? folder.defaultStyle : "");
    setBrandVal(folder.defaultBrand || "");
    setTagsText((folder.defaultTags || []).join(", "));
    setApplyToExisting(true);
    setSaving(false);
  }, [folder]);

  if (!folder) return null;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (saving) return;
    setSaving(true);
    try {
      const parsedTags = tagsText
        .split(/[,，\n]/)
        .map((s) => s.trim())
        .filter(Boolean);
      await onSave(folder.id, {
        ...(licenseTier
          ? { defaultLicenseTier: licenseTier }
          : { clearDefaultLicense: true }),
        ...(curatorMode
          ? {
              metadataOnly,
              ...(styleVal
                ? { defaultStyle: styleVal }
                : { clearDefaultStyle: true }),
              ...(brandVal
                ? { defaultBrand: brandVal }
                : { clearDefaultBrand: true }),
            }
          : {}),
        defaultTags: parsedTags,
        applyToExisting,
      });
      onClose();
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog
      open={Boolean(folder)}
      onOpenChange={(next) => !next && !saving && onClose()}
    >
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2 text-[15px]">
            <FolderCog className="h-4 w-4 text-primary" />
            <span>{curatorMode ? t("folderCurate.title") : t("folderCurate.titleUser")}</span>
          </DialogTitle>
        </DialogHeader>

        <form onSubmit={handleSubmit} className="mt-2 space-y-3.5 text-xs">
          <div className="rounded-lg border border-border bg-card/70 px-3 py-2 space-y-0.5">
            <div className="font-medium text-foreground">{folder.name}</div>
            <div
              className="font-mono text-[12px] text-muted-foreground truncate"
              title={folder.path}
            >
              {folder.path}
            </div>
          </div>

          {curatorMode && (
            <>
              <label className="flex items-start gap-2.5 rounded-lg border border-amber-500/35 bg-amber-500/8 px-3 py-2.5 cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={metadataOnly}
                  onChange={(e) => setMetadataOnly(e.target.checked)}
                  className="mt-0.5 accent-[hsl(var(--primary))]"
                />
                <div className="space-y-1">
                  <div className="flex items-center gap-1.5 font-medium text-foreground">
                    <Fingerprint className="h-3.5 w-3.5 text-amber-500 shrink-0" />
                    <span>{t("folderCurate.metadataOnlyLabel")}</span>
                  </div>
                  <p className="text-[12px] leading-relaxed text-muted-foreground">
                    {t("folderCurate.metadataOnlyDesc")}
                  </p>
                </div>
              </label>

              {metadataOnly && (
                <div className="flex items-center gap-2 rounded-md border border-emerald-500/30 bg-emerald-500/10 px-2.5 py-1.5 text-[12px] text-emerald-600 dark:text-emerald-400">
                  <ShieldAlert className="h-3.5 w-3.5 shrink-0" />
                  <span>{t("folderCurate.metadataOnlyActive")}</span>
                </div>
              )}
            </>
          )}

          <div className={curatorMode ? "grid grid-cols-1 sm:grid-cols-3 gap-2.5" : "space-y-1"}>
            <label className="space-y-1 block">
              <span className="block text-[12px] font-medium text-foreground">
                {t("folderCurate.defaultLicense")}
              </span>
              <select
                value={licenseTier}
                onChange={(e) => setLicenseTier(e.target.value)}
                className="h-8 w-full rounded-md border border-border bg-background text-xs text-foreground focus:border-primary focus:outline-none"
              >
                <option value="">{t("folderCurate.keepAuto")}</option>
                <option value="open_source">{t("license.openSource")}</option>
                <option value="free_commercial">
                  {t("license.freeCommercial")}
                </option>
                <option value="purchased">{t("license.purchased")}</option>
                <option value="system">{t("license.system")}</option>
                <option value="commercial_check">{t("license.check")}</option>
                <option value="restricted">{t("license.restricted")}</option>
              </select>
            </label>

            {curatorMode && (
              <>
                <label className="space-y-1">
                  <span className="block text-[12px] font-medium text-foreground">
                    {t("folderCurate.defaultStyle")}
                  </span>
                  <select
                    value={styleVal}
                    onChange={(e) => setStyleVal(e.target.value)}
                    className="h-8 w-full rounded-md border border-border bg-background text-xs text-foreground focus:border-primary focus:outline-none"
                  >
                    <option value="">{t("filter.styleUnclassified")}</option>
                    {styleOptions.map((s) => (
                      <option key={s} value={s}>
                        {styleLabel(s, t)}
                      </option>
                    ))}
                    {isCustomStyle(styleVal) && !styleOptions.includes(styleVal as never) && (
                      <option value={styleVal}>{styleLabel(styleVal, t)}</option>
                    )}
                  </select>
                </label>

                <label className="space-y-1">
                  <span className="block text-[12px] font-medium text-foreground">
                    {t("folderCurate.defaultBrand")}
                  </span>
                  <select
                    value={brandVal}
                    onChange={(e) => setBrandVal(e.target.value)}
                    className="h-8 w-full rounded-md border border-border bg-background text-xs text-foreground focus:border-primary focus:outline-none"
                  >
                    <option value="">{t("folderCurate.keepAuto")}</option>
                    {BRAND_CATEGORIES.map((b) => (
                      <option key={b} value={b}>
                        {t(BRAND_LABEL_KEYS[b])}
                      </option>
                    ))}
                  </select>
                </label>
              </>
            )}
          </div>

          <div className="space-y-1">
            <label className="block text-[12px] font-medium text-foreground">
              {t("folderCurate.defaultTags")}
            </label>
            <input
              type="text"
              value={tagsText}
              onChange={(e) => setTagsText(e.target.value)}
              placeholder={t("folderCurate.defaultTagsPlaceholder")}
              className="h-8 w-full rounded-md border border-border bg-background px-2.5 text-xs text-foreground placeholder:text-muted-foreground/70 focus:border-primary focus:outline-none"
            />
          </div>

          <label className="flex items-center gap-2 text-xs text-muted-foreground cursor-pointer select-none">
            <input
              type="checkbox"
              checked={applyToExisting}
              onChange={(e) => setApplyToExisting(e.target.checked)}
              className="accent-[hsl(var(--primary))]"
            />
            <span>{t("folderCurate.applyExisting")}</span>
          </label>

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
              <span>{t("common.save")}</span>
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
};
