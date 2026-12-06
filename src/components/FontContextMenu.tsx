import React, { useEffect, useRef } from "react";
import {
  CheckCircle2,
  CloudDownload,
  ExternalLink,
  CloudUpload,
  Columns2,
  Copy,
  FileCode2,
  Files,
  FolderOpen,
  Pencil,
  Power,
  Search,
  Send,
  ShieldCheck,
  ShieldQuestion,
  Sparkles,
  Star,
  ZoomIn,
} from "lucide-react";
import { isPublicDownloadBlocked } from "../lib/licenseReference";
import type { FontRecord, LicenseTier, TargetAppInfo } from "../types";
import { useI18n } from "../lib/i18n";
import type { FontSearchKind } from "../lib/webSearch";
import { resolveTargetAppDisplay, TargetAppIcon } from "./FontToolbar";

interface FontContextMenuProps {
  font: FontRecord | null;
  position: { x: number; y: number } | null;
  onClose: () => void;
  onApply: (font: FontRecord) => void;
  targetApp?: TargetAppInfo;
  targetMode?: string;
  onRevealFolder: (font: FontRecord) => void;
  onToggleActivate: (font: FontRecord) => void;
  onToggleFavorite: (font: FontRecord) => void;
  onQuickSetLicense?: (font: FontRecord, tier: LicenseTier | "reset_auto") => void;
  onAiCheckCopyright?: (font: FontRecord) => void;
  selectedCount?: number;
  onRenameFile?: (font: FontRecord) => void;
  isCompared?: boolean;
  onToggleCompare?: (font: FontRecord) => void;
  onOpenLoupe: (font: FontRecord) => void;
  onInspectInternals: (font: FontRecord) => void;
  onSyncFont: (font: FontRecord) => void;
  canUploadPrivate?: boolean;
  onCopyText: (label: string, value: string) => void;
  onCopyFontFiles?: (font: FontRecord) => void;
  /** Web search for the font's name or license terms (Ctrl/⌘-click: in the browser). */
  onWebSearch?: (
    font: FontRecord,
    kind: FontSearchKind,
    e: { ctrlKey: boolean; metaKey: boolean }
  ) => void;
  /** Display name of the configured search engine, for the menu labels. */
  searchEngineLabel?: string;
}

export const FontContextMenu: React.FC<FontContextMenuProps> = ({
  font,
  position,
  onClose,
  onApply,
  targetApp,
  targetMode,
  onRevealFolder,
  onToggleActivate,
  onToggleFavorite,
  onQuickSetLicense,
  onAiCheckCopyright,
  selectedCount = 1,
  onRenameFile,
  isCompared = false,
  onToggleCompare,
  onOpenLoupe,
  onInspectInternals,
  onSyncFont,
  canUploadPrivate = false,
  onCopyText,
  onCopyFontFiles,
  onWebSearch,
  searchEngineLabel = "",
}) => {
  const { t, locale } = useI18n();
  const menuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!font || !position) return;
    const onDown = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        onClose();
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("mousedown", onDown);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("mousedown", onDown);
      window.removeEventListener("keydown", onKey);
    };
  }, [font, position, onClose]);

  if (!font || !position) return null;

  const vw = typeof window !== "undefined" ? window.innerWidth : 1200;
  const vh = typeof window !== "undefined" ? window.innerHeight : 800;
  const menuW = 236;
  const menuH = 532;
  const left = Math.min(position.x, Math.max(8, vw - menuW - 8));
  const top = Math.min(position.y, Math.max(8, vh - menuH - 8));

  const hasLocalFile =
    !font.filePath.startsWith("cloud://") && !font.filePath.startsWith("blob:");
  const canRenameFile =
    font.sourceType === "folder" && !font.isInstalled && hasLocalFile;
  const primaryName = locale.startsWith("en")
    ? font.familyEn || font.displayName
    : font.displayName;
  const targetDisplay = resolveTargetAppDisplay(targetApp, targetMode);

  return (
    <div
      ref={menuRef}
      style={{ left, top, width: menuW }}
      className="fixed z-50 rounded-lg border border-border bg-popover p-1 text-popover-foreground shadow-popover-soft animate-fade-in select-none"
    >
      {/* Top Group: Cloud Backup/Download, Favorite, Copy Font Name, Apply */}
      {(font.filePath.startsWith("cloud://") ||
        (font.sourceType !== "public" && canUploadPrivate)) && (
        <MenuItem
          icon={
            isPublicDownloadBlocked(font) ? (
              <ExternalLink className="h-3.5 w-3.5" />
            ) : font.filePath.startsWith("cloud://") ? (
              <CloudDownload className="h-3.5 w-3.5" />
            ) : (
              <CloudUpload className="h-3.5 w-3.5" />
            )
          }
          label={
            isPublicDownloadBlocked(font) && selectedCount <= 1
              ? t("ref.getElsewhere")
              : font.filePath.startsWith("cloud://")
              ? selectedCount > 1
                ? t("ctx.downloadCloudMulti", { count: selectedCount })
                : t("card.cloudDownloadTooltip")
              : selectedCount > 1
                ? t("ctx.syncR2Multi", { count: selectedCount })
                : t("ctx.syncR2")
          }
          onClick={() => {
            onSyncFont(font);
            onClose();
          }}
        />
      )}

      <MenuItem
        icon={
          <Star
            className={`h-3.5 w-3.5 ${font.isFavorite ? "fill-current text-foreground" : ""}`}
          />
        }
        label={font.isFavorite ? t("card.unfavoriteTooltip") : t("card.favoriteTooltip")}
        onClick={() => {
          onToggleFavorite(font);
          onClose();
        }}
      />

      <MenuItem
        icon={<Copy className="h-3.5 w-3.5" />}
        label={t("ctx.copyFamily")}
        onClick={() => {
          onCopyText(primaryName, primaryName);
          onClose();
        }}
      />

      {onCopyFontFiles && (hasLocalFile || selectedCount > 1) && (
        <MenuItem
          icon={<Files className="h-3.5 w-3.5" />}
          label={
            selectedCount > 1
              ? t("ctx.copyFontFileMulti", { count: selectedCount })
              : t("ctx.copyFontFile")
          }
          onClick={() => {
            onCopyFontFiles(font);
            onClose();
          }}
        />
      )}

      {onWebSearch && (
        <>
          <MenuItem
            icon={<Search className="h-3.5 w-3.5" />}
            label={t("ctx.searchFont", { engine: searchEngineLabel })}
            title={t("search.ctrlHint")}
            onClick={(e) => {
              onWebSearch(font, "name", e);
              onClose();
            }}
          />
          <MenuItem
            icon={<ShieldQuestion className="h-3.5 w-3.5" />}
            label={t("ctx.searchLicense", { engine: searchEngineLabel })}
            title={t("search.ctrlHint")}
            onClick={(e) => {
              onWebSearch(font, "license", e);
              onClose();
            }}
          />
        </>
      )}

      <MenuItem
        icon={
          targetDisplay.isKnown ? (
            <TargetAppIcon kind={targetDisplay.kind} className="h-3.5 w-3.5" />
          ) : (
            <Send className="h-3.5 w-3.5" />
          )
        }
        label={
          targetDisplay.isKnown
            ? t("detail.applyToApp", { app: targetDisplay.label })
            : t("ctx.apply")
        }
        onClick={() => {
          onApply(font);
          onClose();
        }}
      />

      {onAiCheckCopyright && (
        <MenuItem
          icon={<Sparkles className="h-3.5 w-3.5 text-primary" />}
          label={
            selectedCount > 1
              ? t("ctx.aiCheckCopyrightMulti", { count: selectedCount })
              : t("ctx.aiCheckCopyright")
          }
          onClick={() => {
            onAiCheckCopyright(font);
            onClose();
          }}
        />
      )}

      {onQuickSetLicense && (
        <div className="px-2 py-1">
          <div className="mb-1 flex items-center justify-between gap-1 text-[12px] text-muted-foreground">
            <span className="flex items-center gap-1">
              <ShieldCheck className="h-3 w-3" />
              <span>{t("ctx.quickLicense")}</span>
            </span>
            {selectedCount > 1 && (
              <span className="font-mono text-[11px] text-primary">
                ×{selectedCount}
              </span>
            )}
          </div>
          <div className="grid grid-cols-3 gap-1">
            <button
              type="button"
              onClick={() => {
                onQuickSetLicense(font, "open_source");
                onClose();
              }}
              className="rounded border border-emerald-500/35 bg-emerald-500/10 px-1 py-0.5 text-[11px] font-medium text-emerald-500 hover:bg-emerald-500/20 truncate"
            >
              {t("license.openSource")}
            </button>
            <button
              type="button"
              onClick={() => {
                onQuickSetLicense(font, "free_commercial");
                onClose();
              }}
              className="rounded border border-emerald-500/35 bg-emerald-500/10 px-1 py-0.5 text-[11px] font-medium text-emerald-500 hover:bg-emerald-500/20 truncate"
            >
              {t("license.freeCommercial")}
            </button>
            <button
              type="button"
              onClick={() => {
                onQuickSetLicense(font, "purchased");
                onClose();
              }}
              className="rounded border border-sky-500/35 bg-sky-500/10 px-1 py-0.5 text-[11px] font-medium text-sky-500 hover:bg-sky-500/20 truncate"
            >
              {t("license.purchased")}
            </button>
            <button
              type="button"
              onClick={() => {
                onQuickSetLicense(font, "system");
                onClose();
              }}
              className="rounded border border-teal-500/35 bg-teal-500/10 px-1 py-0.5 text-[11px] font-medium text-teal-600 hover:bg-teal-500/20 truncate dark:text-teal-400"
            >
              {t("license.system")}
            </button>
            <button
              type="button"
              onClick={() => {
                onQuickSetLicense(font, "commercial_check");
                onClose();
              }}
              className="rounded border border-amber-500/35 bg-amber-500/10 px-1 py-0.5 text-[11px] font-medium text-amber-500 hover:bg-amber-500/20 truncate"
            >
              {t("license.check")}
            </button>
            <button
              type="button"
              onClick={() => {
                onQuickSetLicense(font, "restricted");
                onClose();
              }}
              className="rounded border border-rose-500/35 bg-rose-500/10 px-1 py-0.5 text-[11px] font-medium text-rose-500 hover:bg-rose-500/20 truncate"
            >
              {t("license.restricted")}
            </button>
            <button
              type="button"
              onClick={() => {
                onQuickSetLicense(font, "reset_auto");
                onClose();
              }}
              className="rounded border border-border bg-muted/50 px-1 py-0.5 text-[11px] font-medium text-muted-foreground hover:bg-accent hover:text-foreground truncate"
            >
              {t("license.resetAuto")}
            </button>
          </div>
        </div>
      )}

      <div className="my-1 h-px bg-border" />

      {/* Middle Group: Management & File */}
      {!font.isInstalled && (
        <MenuItem
          icon={
            font.isActivated ? (
              <CheckCircle2 className="h-3.5 w-3.5 text-foreground" />
            ) : (
              <Power className="h-3.5 w-3.5" />
            )
          }
          label={font.isActivated ? t("card.deactivateTooltip") : t("card.activateTooltip")}
          onClick={() => {
            onToggleActivate(font);
            onClose();
          }}
        />
      )}

      {onToggleCompare && (
        <MenuItem
          icon={
            <Columns2
              className={`h-3.5 w-3.5 ${isCompared ? "text-foreground" : ""}`}
            />
          }
          label={isCompared ? t("menu.removeCompare") : t("menu.addCompare")}
          onClick={() => {
            onToggleCompare(font);
            onClose();
          }}
        />
      )}

      {hasLocalFile && (
        <MenuItem
          icon={<FolderOpen className="h-3.5 w-3.5" />}
          label={t("ctx.openFolder")}
          onClick={() => {
            onRevealFolder(font);
            onClose();
          }}
        />
      )}

      {canRenameFile && onRenameFile && (
        <MenuItem
          icon={<Pencil className="h-3.5 w-3.5" />}
          label={t("ctx.renameFile")}
          onClick={() => {
            onRenameFile(font);
            onClose();
          }}
        />
      )}

      <div className="my-1 h-px bg-border" />

      {/* Bottom Group: Inspect & Technical Copy */}
      <MenuItem
        icon={<ZoomIn className="h-3.5 w-3.5" />}
        label={t("ctx.openLoupe")}
        onClick={() => {
          onOpenLoupe(font);
          onClose();
        }}
      />

      <MenuItem
        icon={<FileCode2 className="h-3.5 w-3.5" />}
        label={t("ctx.inspectInternals")}
        onClick={() => {
          onInspectInternals(font);
          onClose();
        }}
      />

      <MenuItem
        icon={<Copy className="h-3.5 w-3.5" />}
        label={t("ctx.copyPostScript")}
        onClick={() => {
          onCopyText("PostScript", font.postscriptName);
          onClose();
        }}
      />

      {hasLocalFile && (
        <MenuItem
          icon={<Copy className="h-3.5 w-3.5" />}
          label={t("ctx.copyPath")}
          onClick={() => {
            onCopyText(t("detail.localPath"), font.filePath);
            onClose();
          }}
        />
      )}
    </div>
  );
};

const MenuItem: React.FC<{
  icon: React.ReactNode;
  label: string;
  title?: string;
  onClick: (e: React.MouseEvent) => void;
}> = ({ icon, label, title, onClick }) => (
  <button
    type="button"
    title={title}
    onClick={onClick}
    className="flex w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-xs text-foreground transition-colors hover:bg-accent"
  >
    <span className="shrink-0 text-muted-foreground">{icon}</span>
    <span className="truncate">{label}</span>
  </button>
);
