import React, { useCallback, useEffect, useRef, useState } from "react";
import {
  ArrowUp,
  ChevronRight,
  Folder,
  FolderOpen,
  FolderPlus,
  HardDrive,
  Loader2,
  MonitorUp,
} from "lucide-react";
import type { FsDirectoryEntry } from "../types";
import { addWatchedFolderByPath, listFsDirectory } from "../lib/tauri";
import { buildBrowserFolderFromFiles, type BrowserFolderBundle } from "../lib/browserFonts";
import { useI18n } from "../lib/i18n";
import { cn } from "../lib/utils";
import { Button } from "./ui/button";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "./ui/dialog";
import { Input } from "./ui/input";

interface FolderPickerDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onAddedBridgeFolder: (msg: string) => void;
  onAddedBrowserBundle: (bundle: BrowserFolderBundle) => void;
}

export const FolderPickerDialog: React.FC<FolderPickerDialogProps> = ({
  open,
  onOpenChange,
  onAddedBridgeFolder,
  onAddedBrowserBundle,
}) => {
  const { t } = useI18n();
  const [currentPath, setCurrentPath] = useState("");
  const [parentPath, setParentPath] = useState<string | null>(null);
  const [entries, setEntries] = useState<FsDirectoryEntry[]>([]);
  const [shortcuts, setShortcuts] = useState<FsDirectoryEntry[]>([]);
  const [pathInput, setPathInput] = useState("");
  const [aliasInput, setAliasInput] = useState("");
  const [loadingDir, setLoadingDir] = useState(false);
  const [bridgeOffline, setBridgeOffline] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const dirInputRef = useRef<HTMLInputElement | null>(null);
  const tRef = useRef(t);
  tRef.current = t;

  const loadDirectory = useCallback(async (targetPath: string) => {
    setLoadingDir(true);
    setErrorMsg(null);
    try {
      const res = await listFsDirectory(targetPath);
      setBridgeOffline(false);
      setCurrentPath(res.currentPath);
      setParentPath(res.parentPath ?? null);
      setEntries(res.entries || []);
      setShortcuts(res.shortcuts || []);
      setPathInput(res.currentPath);
    } catch (err) {
      const msg = String(err);
      if (msg.toLowerCase().includes("fetch") || msg.toLowerCase().includes("network")) {
        setBridgeOffline(true);
        setErrorMsg(tRef.current("picker.bridgeOffline"));
      } else {
        setErrorMsg(msg);
      }
    } finally {
      setLoadingDir(false);
    }
  }, []);

  useEffect(() => {
    if (open) {
      loadDirectory("");
      setAliasInput("");
    }
  }, [open, loadDirectory]);

  const handleAttachDirInput = (el: HTMLInputElement | null) => {
    dirInputRef.current = el;
    if (el) {
      el.setAttribute("webkitdirectory", "");
      el.setAttribute("directory", "");
    }
  };

  const handleBrowserFilesChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = e.target.files;
    if (!files || files.length === 0) return;
    const bundle = buildBrowserFolderFromFiles(files);
    e.target.value = "";
    onAddedBrowserBundle(bundle);
    onOpenChange(false);
  };

  const handleConfirmBridgePath = async () => {
    const target = pathInput.trim();
    if (!target) {
      setErrorMsg(t("picker.pathRequired"));
      return;
    }
    setSubmitting(true);
    setErrorMsg(null);
    try {
      const [folder, report] = await addWatchedFolderByPath(
        target,
        aliasInput.trim() || undefined
      );
      onAddedBridgeFolder(
        t("notice.folderAdded", {
          name: folder.name,
          count: report.addedOrUpdated,
        })
      );
      onOpenChange(false);
    } catch (err) {
      setErrorMsg(String(err));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-2xl p-0 overflow-hidden">
        <DialogHeader className="border-b border-border px-5 py-3.5">
          <DialogTitle className="flex items-center gap-2">
            <FolderPlus className="h-4 w-4 text-primary" />
            <span>{t("picker.title")}</span>
          </DialogTitle>
        </DialogHeader>

        <div className="p-5 space-y-4 text-xs">
          {/* Native Browser Directory Dialog */}
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-primary/35 bg-primary/10 px-3.5 py-2.5">
            <div className="min-w-0">
              <div className="font-medium text-foreground">
                {t("picker.browserTitle")}
              </div>
              <div className="text-[11px] text-muted-foreground">
                {t("picker.browserDesc")}
              </div>
            </div>
            <input
              ref={handleAttachDirInput}
              type="file"
              multiple
              className="hidden"
              onChange={handleBrowserFilesChange}
            />
            <Button size="sm" onClick={() => dirInputRef.current?.click()}>
              <MonitorUp className="h-3.5 w-3.5" />
              <span>{t("picker.browserBtn")}</span>
            </Button>
          </div>

          {/* Local Bridge Disk Directory Browser */}
          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <span className="font-medium text-foreground">
                {t("picker.diskTitle")}
              </span>
              {loadingDir && <Loader2 className="h-3.5 w-3.5 animate-spin text-primary" />}
            </div>

            {/* Path input & up button */}
            <div className="flex items-center gap-1.5">
              <Button
                size="icon"
                variant="outline"
                disabled={!currentPath || bridgeOffline}
                onClick={() => loadDirectory(parentPath ?? "")}
                title={t("picker.upDir")}
              >
                <ArrowUp className="h-3.5 w-3.5" />
              </Button>
              <Input
                value={pathInput}
                onChange={(e) => setPathInput(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") loadDirectory(pathInput);
                }}
                placeholder={t("picker.pathPlaceholder")}
                className="font-mono text-[11.5px]"
              />
              <Button
                size="sm"
                variant="secondary"
                disabled={bridgeOffline}
                onClick={() => loadDirectory(pathInput)}
              >
                {t("picker.openDir")}
              </Button>
            </div>

            {!bridgeOffline && (
              <div className="grid grid-cols-12 gap-2 h-56">
                {/* Shortcuts & Drives */}
                <div className="col-span-4 overflow-y-auto rounded-md border border-border bg-surface/60 p-1.5 space-y-0.5">
                  {shortcuts.map((s) => (
                    <button
                      key={s.path}
                      type="button"
                      onClick={() => loadDirectory(s.path)}
                      className={cn(
                        "flex w-full items-center gap-1.5 rounded px-2 py-1.5 text-left transition-colors",
                        currentPath === s.path
                          ? "bg-primary/15 text-foreground font-medium"
                          : "text-muted-foreground hover:bg-accent/60 hover:text-foreground"
                      )}
                    >
                      {s.isDrive ? (
                        <HardDrive className="h-3.5 w-3.5 shrink-0 text-amber-500" />
                      ) : (
                        <FolderOpen className="h-3.5 w-3.5 shrink-0 text-primary" />
                      )}
                      <span className="truncate">{s.name}</span>
                    </button>
                  ))}
                </div>

                {/* Folder Entries */}
                <div className="col-span-8 overflow-y-auto rounded-md border border-border bg-card p-1.5 space-y-0.5">
                  {entries.length === 0 ? (
                    <div className="flex h-full items-center justify-center text-muted-foreground">
                      {t("picker.emptySubdirs")}
                    </div>
                  ) : (
                    entries.map((ent) => (
                      <button
                        key={ent.path}
                        type="button"
                        onClick={() => loadDirectory(ent.path)}
                        className="flex w-full items-center justify-between rounded px-2 py-1.5 text-left text-foreground/90 transition-colors hover:bg-accent/60"
                      >
                        <span className="flex items-center gap-2 min-w-0">
                          {ent.isDrive ? (
                            <HardDrive className="h-3.5 w-3.5 shrink-0 text-amber-500" />
                          ) : (
                            <Folder className="h-3.5 w-3.5 shrink-0 text-amber-500/85" />
                          )}
                          <span className="truncate">{ent.name}</span>
                        </span>
                        <span className="flex items-center gap-1 shrink-0 text-[11px] text-muted-foreground">
                          {ent.fontCount > 0 && (
                            <span className="rounded bg-primary/15 px-1.5 py-px text-primary font-medium">
                              {t("picker.fontsCount", { count: ent.fontCount })}
                            </span>
                          )}
                          <ChevronRight className="h-3 w-3 opacity-60" />
                        </span>
                      </button>
                    ))
                  )}
                </div>
              </div>
            )}

            <div className="flex items-center gap-2 pt-1">
              <Input
                value={aliasInput}
                onChange={(e) => setAliasInput(e.target.value)}
                placeholder={t("picker.aliasPlaceholder")}
                className="flex-1"
              />
            </div>

            {errorMsg && (
              <div className="rounded-md border border-amber-500/35 bg-amber-500/10 px-3 py-2 text-[11.5px] text-foreground">
                {errorMsg}
              </div>
            )}
          </div>
        </div>

        <div className="flex items-center justify-end gap-2 border-t border-border bg-surface/60 px-5 py-3">
          <Button variant="ghost" onClick={() => onOpenChange(false)}>
            {t("common.close")}
          </Button>
          <Button
            onClick={handleConfirmBridgePath}
            disabled={submitting || bridgeOffline || !pathInput.trim()}
          >
            {submitting ? t("picker.scanning") : t("picker.addAndScan")}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
};
