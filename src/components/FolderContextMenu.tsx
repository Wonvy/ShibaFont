import React, { useEffect, useRef } from "react";
import {
  Check,
  CloudUpload,
  FolderCog,
  FolderOpen,
  Pencil,
  PowerOff,
  RefreshCw,
  Trash2,
  Zap,
} from "lucide-react";
import type { WatchedFolder } from "../types";
import { useI18n } from "../lib/i18n";

interface FolderContextMenuProps {
  folder: WatchedFolder | null;
  subfolder?: { path: string; name: string } | null;
  position: { x: number; y: number } | null;
  canUploadPrivate?: boolean;
  curatorMode?: boolean;
  includeSubfolderCount?: boolean;
  onClose: () => void;
  onEditRemark: (folder: WatchedFolder) => void;
  onEditCurateOptions?: (folder: WatchedFolder) => void;
  onToggleIncludeSubfolderCount?: (folder: WatchedFolder) => void;
  onRevealFolder: (folder: WatchedFolder, subfolderPath?: string) => void;
  onRescanFolder: (folder: WatchedFolder, subfolderPath?: string) => void;
  onBatchActivateFolder?: (
    folder: WatchedFolder,
    activated: boolean,
    subfolderPath?: string
  ) => void;
  onSyncFolder?: (folder: WatchedFolder) => void;
  onRemoveFolder: (folder: WatchedFolder) => void;
}

export const FolderContextMenu: React.FC<FolderContextMenuProps> = ({
  folder,
  subfolder = null,
  position,
  canUploadPrivate = false,
  curatorMode = false,
  includeSubfolderCount = true,
  onClose,
  onEditRemark,
  onEditCurateOptions,
  onToggleIncludeSubfolderCount,
  onRevealFolder,
  onRescanFolder,
  onBatchActivateFolder,
  onSyncFolder,
  onRemoveFolder,
}) => {
  const { t } = useI18n();
  const menuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!folder || !position) return;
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
  }, [folder, position, onClose]);

  if (!folder || !position) return null;

  const isBrowser = folder.id.startsWith("browser:");
  const vw = typeof window !== "undefined" ? window.innerWidth : 1200;
  const vh = typeof window !== "undefined" ? window.innerHeight : 800;
  const menuW = 224;
  const menuH = 292;
  const left = Math.min(position.x, Math.max(8, vw - menuW - 8));
  const top = Math.min(position.y, Math.max(8, vh - menuH - 8));

  return (
    <div
      ref={menuRef}
      style={{ left, top, width: menuW }}
      onContextMenu={(e) => e.preventDefault()}
      className="fixed z-50 rounded-lg border border-border bg-popover p-1 text-popover-foreground shadow-popover-soft animate-fade-in select-none"
    >
      {subfolder ? (
        <>
          <div className="mb-1 border-b border-border/70 px-2.5 py-1 text-[11px] font-medium text-muted-foreground truncate" title={subfolder.path}>
            {subfolder.name}
          </div>
          {!isBrowser && (
            <button
              type="button"
              onClick={() => {
                onRevealFolder(folder, subfolder.path);
                onClose();
              }}
              className="flex w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-xs text-foreground transition-colors hover:bg-accent"
            >
              <FolderOpen className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
              <span className="truncate">{t("folderCtx.openDir")}</span>
            </button>
          )}
          <button
            type="button"
            onClick={() => {
              onRescanFolder(folder, subfolder.path);
              onClose();
            }}
            className="flex w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-xs text-foreground transition-colors hover:bg-accent"
          >
            <RefreshCw className="h-3.5 w-3.5 shrink-0 text-primary" />
            <span className="truncate">{t("folderCtx.rescanSubfolder")}</span>
          </button>
          {!isBrowser && onBatchActivateFolder && (
            <>
              <button
                type="button"
                onClick={() => {
                  onBatchActivateFolder(folder, true, subfolder.path);
                  onClose();
                }}
                className="flex w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-xs text-foreground transition-colors hover:bg-accent"
              >
                <Zap className="h-3.5 w-3.5 shrink-0 text-emerald-500" />
                <span className="truncate">{t("batchAct.activateFolder")}</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  onBatchActivateFolder(folder, false, subfolder.path);
                  onClose();
                }}
                className="flex w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-xs text-foreground transition-colors hover:bg-accent"
              >
                <PowerOff className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
                <span className="truncate">{t("batchAct.deactivateFolder")}</span>
              </button>
            </>
          )}
          <div className="my-1 h-px bg-border" />
          <button
            type="button"
            onClick={() => {
              onRescanFolder(folder);
              onClose();
            }}
            className="flex w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-xs text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
          >
            <RefreshCw className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
            <span className="truncate">{t("folderCtx.rescanParent")}</span>
          </button>
          {!isBrowser && onEditCurateOptions && (
            <button
              type="button"
              onClick={() => {
                onEditCurateOptions(folder);
                onClose();
              }}
              className="flex w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-xs text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
            >
              <FolderCog className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
              <span className="truncate">
                {curatorMode ? t("folderCtx.curateOptions") : t("folderCtx.curateOptionsUser")}
              </span>
            </button>
          )}
        </>
      ) : (
        <>
      <button
        type="button"
        onClick={() => {
          onEditRemark(folder);
          onClose();
        }}
        className="flex w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-xs text-foreground transition-colors hover:bg-accent"
      >
        <Pencil className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
        <span className="truncate">{t("folderCtx.editRemark")}</span>
      </button>

      {!isBrowser && onEditCurateOptions && (
        <button
          type="button"
          onClick={() => {
            onEditCurateOptions(folder);
            onClose();
          }}
          className="flex w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-xs text-foreground transition-colors hover:bg-accent"
        >
          <FolderCog className="h-3.5 w-3.5 shrink-0 text-primary" />
          <span className="truncate">{t("folderCtx.curateOptions")}</span>
        </button>
      )}

      {!isBrowser && (
        <button
          type="button"
          onClick={() => {
            onRevealFolder(folder);
            onClose();
          }}
          className="flex w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-xs text-foreground transition-colors hover:bg-accent"
        >
          <FolderOpen className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
          <span className="truncate">{t("folderCtx.openDir")}</span>
        </button>
      )}

      {!isBrowser && canUploadPrivate && onSyncFolder && (
        <button
          type="button"
          onClick={() => {
            onSyncFolder(folder);
            onClose();
          }}
          className="flex w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-xs text-foreground transition-colors hover:bg-accent"
        >
          <CloudUpload className="h-3.5 w-3.5 shrink-0 text-primary" />
          <span className="truncate">{t("folderCtx.syncR2")}</span>
        </button>
      )}

      {!isBrowser && onToggleIncludeSubfolderCount && (
        <button
          type="button"
          role="menuitemcheckbox"
          aria-checked={includeSubfolderCount}
          onClick={() => {
            onToggleIncludeSubfolderCount(folder);
            onClose();
          }}
          className="flex w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-xs text-foreground transition-colors hover:bg-accent"
        >
          <span className="flex h-3.5 w-3.5 shrink-0 items-center justify-center rounded border border-border bg-background/60">
            {includeSubfolderCount && <Check className="h-3 w-3 text-primary" />}
          </span>
          <span className="truncate">{t("folderCtx.includeSubfolderCount")}</span>
        </button>
      )}

      {!isBrowser && onBatchActivateFolder && (
        <>
          <button
            type="button"
            onClick={() => {
              onBatchActivateFolder(folder, true);
              onClose();
            }}
            className="flex w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-xs text-foreground transition-colors hover:bg-accent"
          >
            <Zap className="h-3.5 w-3.5 shrink-0 text-emerald-500" />
            <span className="truncate">{t("batchAct.activateFolder")}</span>
          </button>
          <button
            type="button"
            onClick={() => {
              onBatchActivateFolder(folder, false);
              onClose();
            }}
            className="flex w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-xs text-foreground transition-colors hover:bg-accent"
          >
            <PowerOff className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
            <span className="truncate">{t("batchAct.deactivateFolder")}</span>
          </button>
        </>
      )}

      <button
        type="button"
        onClick={() => {
          onRescanFolder(folder);
          onClose();
        }}
        className="flex w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-xs text-foreground transition-colors hover:bg-accent"
      >
        <RefreshCw className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
        <span className="truncate">{t("folderCtx.rescan")}</span>
      </button>

      <div className="my-1 h-px bg-border" />

      <button
        type="button"
        onClick={() => {
          onRemoveFolder(folder);
          onClose();
        }}
        className="flex w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-xs text-destructive transition-colors hover:bg-destructive/10"
      >
        <Trash2 className="h-3.5 w-3.5 shrink-0" />
        <span className="truncate">{t("folderCtx.remove")}</span>
      </button>
        </>
      )}
    </div>
  );
};
