import React, { useEffect, useRef } from "react";
import {
  CheckCircle2,
  CloudDownload,
  CloudUpload,
  Columns2,
  Copy,
  FileCode2,
  FolderOpen,
  Power,
  Send,
  Star,
  ZoomIn,
} from "lucide-react";
import type { FontRecord } from "../types";
import { useI18n } from "../lib/i18n";

interface FontContextMenuProps {
  font: FontRecord | null;
  position: { x: number; y: number } | null;
  onClose: () => void;
  onApply: (font: FontRecord) => void;
  onRevealFolder: (font: FontRecord) => void;
  onToggleActivate: (font: FontRecord) => void;
  onToggleFavorite: (font: FontRecord) => void;
  isCompared?: boolean;
  onToggleCompare?: (font: FontRecord) => void;
  onOpenLoupe: (font: FontRecord) => void;
  onInspectInternals: (font: FontRecord) => void;
  onSyncFont: (font: FontRecord) => void;
  canUploadPrivate?: boolean;
  onCopyText: (label: string, value: string) => void;
}

export const FontContextMenu: React.FC<FontContextMenuProps> = ({
  font,
  position,
  onClose,
  onApply,
  onRevealFolder,
  onToggleActivate,
  onToggleFavorite,
  isCompared = false,
  onToggleCompare,
  onOpenLoupe,
  onInspectInternals,
  onSyncFont,
  canUploadPrivate = false,
  onCopyText,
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
  const menuW = 228;
  const menuH = 360;
  const left = Math.min(position.x, Math.max(8, vw - menuW - 8));
  const top = Math.min(position.y, Math.max(8, vh - menuH - 8));

  const hasLocalFile =
    !font.filePath.startsWith("cloud://") && !font.filePath.startsWith("blob:");
  const primaryName = locale.startsWith("en")
    ? font.familyEn || font.displayName
    : font.displayName;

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
            font.filePath.startsWith("cloud://") ? (
              <CloudDownload className="h-3.5 w-3.5" />
            ) : (
              <CloudUpload className="h-3.5 w-3.5" />
            )
          }
          label={
            font.filePath.startsWith("cloud://")
              ? t("card.cloudDownloadTooltip")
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

      <MenuItem
        icon={<Send className="h-3.5 w-3.5" />}
        label={t("ctx.apply")}
        onClick={() => {
          onApply(font);
          onClose();
        }}
      />

      <div className="my-1 h-px bg-border" />

      {/* Middle Group: Management & File */}
      {!font.isInstalled && !font.filePath.startsWith("cloud://") && (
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
  onClick: () => void;
}> = ({ icon, label, onClick }) => (
  <button
    type="button"
    onClick={onClick}
    className="flex w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-xs text-foreground transition-colors hover:bg-accent"
  >
    <span className="shrink-0 text-muted-foreground">{icon}</span>
    <span className="truncate">{label}</span>
  </button>
);
