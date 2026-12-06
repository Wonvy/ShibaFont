import React, { useEffect, useRef, useState } from "react";
import {
  Check,
  CheckCircle2,
  ChevronRight,
  CloudDownload,
  CloudUpload,
  Columns2,
  Copy,
  ExternalLink,
  FileCode2,
  Files,
  FolderOpen,
  Minus,
  MoreHorizontal,
  Pencil,
  Plus,
  Power,
  Search,
  Send,
  ShieldCheck,
  ShieldQuestion,
  Sparkles,
  Star,
  Tag,
  ZoomIn,
} from "lucide-react";
import { isPublicDownloadBlocked } from "../lib/licenseReference";
import { normalizeCollectionColor } from "../lib/collectionColors";
import type { FontCollection, FontRecord, LicenseTier, TargetAppInfo } from "../types";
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
  collections?: FontCollection[];
  targetFonts?: FontRecord[];
  onSetFontsCollection?: (
    collectionId: string,
    fonts: FontRecord[],
    member: boolean
  ) => Promise<void> | void;
  onCreateCollectionWithFonts?: (
    name: string,
    fonts: FontRecord[]
  ) => Promise<void> | void;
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

type SubmenuId = "collections" | "copy" | "license" | "more";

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
  collections = [],
  targetFonts,
  onSetFontsCollection,
  onCreateCollectionWithFonts,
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
  const [openSubmenu, setOpenSubmenu] = useState<SubmenuId | null>(null);
  const [newColName, setNewColName] = useState("");
  const [creatingCol, setCreatingCol] = useState(false);

  useEffect(() => {
    setOpenSubmenu(null);
    setNewColName("");
    setCreatingCol(false);
  }, [font?.id, position?.x, position?.y]);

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
  const menuW = 220;
  const menuH = 332;
  const subW = 236;
  const left = Math.min(position.x, Math.max(8, vw - menuW - 8));
  const top = Math.min(position.y, Math.max(8, vh - menuH - 8));
  const openSubLeft = left + menuW + subW + 12 > vw;
  const alignSubBottom = top > vh - 330;

  const hasLocalFile =
    !font.filePath.startsWith("cloud://") && !font.filePath.startsWith("blob:");
  const canRenameFile =
    font.sourceType === "folder" && !font.isInstalled && hasLocalFile;
  const primaryName = locale.startsWith("en")
    ? font.familyEn || font.displayName
    : font.displayName;
  const targetDisplay = resolveTargetAppDisplay(targetApp, targetMode);
  const showCloudAction =
    font.filePath.startsWith("cloud://") ||
    (font.sourceType !== "public" && canUploadPrivate);
  const showLicenseSubmenu = Boolean(
    onAiCheckCopyright || onWebSearch || onQuickSetLicense
  );
  const eligibleCollectionTargets = (
    targetFonts && targetFonts.length > 0 ? targetFonts : [font]
  ).filter((f) => !f.filePath.startsWith("blob:"));
  const showCollectionsSubmenu =
    eligibleCollectionTargets.length > 0 &&
    Boolean(onSetFontsCollection || onCreateCollectionWithFonts);

  const handleQuickCreateCollection = async (e: React.FormEvent) => {
    e.preventDefault();
    const clean = newColName.trim();
    if (!clean || creatingCol || !onCreateCollectionWithFonts) return;
    setCreatingCol(true);
    try {
      await onCreateCollectionWithFonts(clean, eligibleCollectionTargets);
      setNewColName("");
    } finally {
      setCreatingCol(false);
    }
  };

  return (
    <div
      ref={menuRef}
      style={{ left, top, width: menuW }}
      className="fixed z-50 rounded-lg border border-border bg-popover p-1 text-popover-foreground shadow-popover-soft animate-fade-in select-none"
    >
      {/* Core actions */}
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
        onHover={() => setOpenSubmenu(null)}
        onClick={() => {
          onApply(font);
          onClose();
        }}
      />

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
          onHover={() => setOpenSubmenu(null)}
          onClick={() => {
            onToggleActivate(font);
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
        onHover={() => setOpenSubmenu(null)}
        onClick={() => {
          onToggleFavorite(font);
          onClose();
        }}
      />

      {showCollectionsSubmenu && (
        <SubmenuTrigger
          icon={<Tag className="h-3.5 w-3.5" />}
          label={t("ctx.submenuCollections")}
          badge={selectedCount > 1 ? `×${selectedCount}` : undefined}
          open={openSubmenu === "collections"}
          openLeft={openSubLeft}
          alignBottom={alignSubBottom}
          subWidth={228}
          onOpen={() => setOpenSubmenu("collections")}
          onToggle={() =>
            setOpenSubmenu((prev) => (prev === "collections" ? null : "collections"))
          }
        >
          {collections.length === 0 ? (
            <div className="px-2 py-2 text-[11.5px] text-muted-foreground">
              {t("ctx.collectionsEmpty")}
            </div>
          ) : (
            <div className="max-h-52 space-y-0.5 overflow-y-auto">
              {collections.map((col) => {
                const inCount = eligibleCollectionTargets.filter((f) =>
                  f.collectionIds.includes(col.id)
                ).length;
                const allIn = inCount === eligibleCollectionTargets.length;
                const someIn = inCount > 0 && !allIn;
                const dotColor = normalizeCollectionColor(col.color);
                return (
                  <button
                    key={col.id}
                    type="button"
                    onClick={() => {
                      void onSetFontsCollection?.(
                        col.id,
                        eligibleCollectionTargets,
                        !allIn
                      );
                    }}
                    className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-xs text-popover-foreground transition-colors hover:bg-accent"
                  >
                    <span
                      className={`flex h-3.5 w-3.5 shrink-0 items-center justify-center rounded border transition-colors ${
                        allIn
                          ? "border-primary bg-primary text-primary-foreground"
                          : someIn
                            ? "border-primary/60 bg-primary/15 text-primary"
                            : "border-border bg-background/60"
                      }`}
                    >
                      {allIn ? (
                        <Check className="h-2.5 w-2.5" />
                      ) : someIn ? (
                        <Minus className="h-2.5 w-2.5" />
                      ) : null}
                    </span>
                    {dotColor && (
                      <span
                        className="h-2 w-2 shrink-0 rounded-full"
                        style={{ backgroundColor: dotColor }}
                      />
                    )}
                    <span className="min-w-0 flex-1 truncate">{col.name}</span>
                    <span className="shrink-0 font-mono text-[11px] tabular-nums text-muted-foreground">
                      {col.fontCount}
                    </span>
                  </button>
                );
              })}
            </div>
          )}

          {onCreateCollectionWithFonts && (
            <>
              <div className="my-1 h-px bg-border" />
              <form
                onSubmit={(e) => void handleQuickCreateCollection(e)}
                onClick={(e) => e.stopPropagation()}
                className="flex items-center gap-1 px-1 py-0.5"
              >
                <input
                  value={newColName}
                  disabled={creatingCol}
                  onChange={(e) => setNewColName(e.target.value)}
                  onKeyDown={(e) => {
                    e.stopPropagation();
                    if (e.key === "Escape") {
                      if (newColName) {
                        setNewColName("");
                      } else {
                        onClose();
                      }
                    }
                  }}
                  placeholder={t("ctx.newCollectionPlaceholder")}
                  className="h-6.5 min-w-0 flex-1 rounded-md border border-border bg-background px-2 text-[11.5px] text-foreground placeholder:text-muted-foreground/70 focus:border-primary focus:outline-none"
                />
                <button
                  type="submit"
                  disabled={!newColName.trim() || creatingCol}
                  title={t("sidebar.newCollection")}
                  className="inline-flex h-6.5 w-6.5 shrink-0 items-center justify-center rounded-md bg-primary/12 text-primary transition-colors hover:bg-primary/20 disabled:opacity-35"
                >
                  <Plus className="h-3.5 w-3.5" />
                </button>
              </form>
            </>
          )}
        </SubmenuTrigger>
      )}

      {showCloudAction && (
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
          onHover={() => setOpenSubmenu(null)}
          onClick={() => {
            onSyncFont(font);
            onClose();
          }}
        />
      )}

      {/* File actions */}
      {((onCopyFontFiles && (hasLocalFile || selectedCount > 1)) || hasLocalFile) && (
        <div className="my-1 h-px bg-border" />
      )}

      {onCopyFontFiles && (hasLocalFile || selectedCount > 1) && (
        <MenuItem
          icon={<Files className="h-3.5 w-3.5" />}
          label={
            selectedCount > 1
              ? t("ctx.copyFontFileMulti", { count: selectedCount })
              : t("ctx.copyFontFile")
          }
          shortcut="Ctrl+C"
          onHover={() => setOpenSubmenu(null)}
          onClick={() => {
            onCopyFontFiles(font);
            onClose();
          }}
        />
      )}

      {hasLocalFile && (
        <MenuItem
          icon={<FolderOpen className="h-3.5 w-3.5" />}
          label={t("ctx.openFolder")}
          onHover={() => setOpenSubmenu(null)}
          onClick={() => {
            onRevealFolder(font);
            onClose();
          }}
        />
      )}

      <div className="my-1 h-px bg-border" />

      {/* Submenu 1: Copy info */}
      <SubmenuTrigger
        icon={<Copy className="h-3.5 w-3.5" />}
        label={t("ctx.submenuCopy")}
        open={openSubmenu === "copy"}
        openLeft={openSubLeft}
        alignBottom={alignSubBottom}
        subWidth={208}
        onOpen={() => setOpenSubmenu("copy")}
        onToggle={() => setOpenSubmenu((prev) => (prev === "copy" ? null : "copy"))}
      >
        <MenuItem
          icon={<Copy className="h-3.5 w-3.5" />}
          label={t("ctx.copyFamily")}
          onClick={() => {
            onCopyText(primaryName, primaryName);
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
      </SubmenuTrigger>

      {/* Submenu 2: License & Lookup */}
      {showLicenseSubmenu && (
        <SubmenuTrigger
          icon={<ShieldCheck className="h-3.5 w-3.5" />}
          label={t("ctx.submenuLicense")}
          badge={selectedCount > 1 && onQuickSetLicense ? `×${selectedCount}` : undefined}
          open={openSubmenu === "license"}
          openLeft={openSubLeft}
          alignBottom={alignSubBottom}
          subWidth={subW}
          onOpen={() => setOpenSubmenu("license")}
          onToggle={() => setOpenSubmenu((prev) => (prev === "license" ? null : "license"))}
        >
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

          {onQuickSetLicense && (
            <>
              {(onAiCheckCopyright || onWebSearch) && <div className="my-1 h-px bg-border" />}
              <div className="px-2 py-1">
                <div className="mb-1.5 flex items-center justify-between gap-1 text-[11.5px] text-muted-foreground">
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
                    className="truncate rounded border border-emerald-500/35 bg-emerald-500/10 px-1 py-0.5 text-[11px] font-medium text-emerald-500 hover:bg-emerald-500/20"
                  >
                    {t("license.openSource")}
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      onQuickSetLicense(font, "free_commercial");
                      onClose();
                    }}
                    className="truncate rounded border border-emerald-500/35 bg-emerald-500/10 px-1 py-0.5 text-[11px] font-medium text-emerald-500 hover:bg-emerald-500/20"
                  >
                    {t("license.freeCommercial")}
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      onQuickSetLicense(font, "purchased");
                      onClose();
                    }}
                    className="truncate rounded border border-sky-500/35 bg-sky-500/10 px-1 py-0.5 text-[11px] font-medium text-sky-500 hover:bg-sky-500/20"
                  >
                    {t("license.purchased")}
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      onQuickSetLicense(font, "system");
                      onClose();
                    }}
                    className="truncate rounded border border-teal-500/35 bg-teal-500/10 px-1 py-0.5 text-[11px] font-medium text-teal-600 hover:bg-teal-500/20 dark:text-teal-400"
                  >
                    {t("license.system")}
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      onQuickSetLicense(font, "commercial_check");
                      onClose();
                    }}
                    className="truncate rounded border border-amber-600/40 bg-amber-500/12 px-1 py-0.5 text-[11px] font-medium text-amber-800 hover:bg-amber-500/20 dark:border-amber-500/35 dark:bg-amber-500/10 dark:text-amber-400"
                  >
                    {t("license.check")}
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      onQuickSetLicense(font, "restricted");
                      onClose();
                    }}
                    className="truncate rounded border border-rose-500/35 bg-rose-500/10 px-1 py-0.5 text-[11px] font-medium text-rose-500 hover:bg-rose-500/20"
                  >
                    {t("license.restricted")}
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      onQuickSetLicense(font, "reset_auto");
                      onClose();
                    }}
                    className="col-span-3 truncate rounded border border-border bg-muted/50 px-1 py-0.5 text-[11px] font-medium text-muted-foreground hover:bg-accent hover:text-foreground"
                  >
                    {t("license.resetAuto")}
                  </button>
                </div>
              </div>
            </>
          )}
        </SubmenuTrigger>
      )}

      {/* Submenu 3: More Actions */}
      <SubmenuTrigger
        icon={<MoreHorizontal className="h-3.5 w-3.5" />}
        label={t("ctx.submenuMore")}
        open={openSubmenu === "more"}
        openLeft={openSubLeft}
        alignBottom={alignSubBottom}
        subWidth={204}
        onOpen={() => setOpenSubmenu("more")}
        onToggle={() => setOpenSubmenu((prev) => (prev === "more" ? null : "more"))}
      >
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

        {canRenameFile && onRenameFile && (
          <>
            <div className="my-1 h-px bg-border" />
            <MenuItem
              icon={<Pencil className="h-3.5 w-3.5" />}
              label={t("ctx.renameFile")}
              onClick={() => {
                onRenameFile(font);
                onClose();
              }}
            />
          </>
        )}
      </SubmenuTrigger>
    </div>
  );
};

const MenuItem: React.FC<{
  icon: React.ReactNode;
  label: string;
  title?: string;
  shortcut?: string;
  onHover?: () => void;
  onClick: (e: React.MouseEvent) => void;
}> = ({ icon, label, title, shortcut, onHover, onClick }) => (
  <button
    type="button"
    title={title}
    onMouseEnter={onHover}
    onClick={onClick}
    className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-xs text-popover-foreground transition-colors hover:bg-accent"
  >
    <span className="shrink-0 text-muted-foreground">{icon}</span>
    <span className="min-w-0 flex-1 truncate">{label}</span>
    {shortcut && (
      <span className="shrink-0 font-mono text-[10.5px] text-muted-foreground/75">
        {shortcut}
      </span>
    )}
  </button>
);

const SubmenuTrigger: React.FC<{
  icon: React.ReactNode;
  label: string;
  badge?: string;
  open: boolean;
  openLeft: boolean;
  alignBottom: boolean;
  subWidth: number;
  onOpen: () => void;
  onToggle: () => void;
  children: React.ReactNode;
}> = ({
  icon,
  label,
  badge,
  open,
  openLeft,
  alignBottom,
  subWidth,
  onOpen,
  onToggle,
  children,
}) => (
  <div className="relative" onMouseEnter={onOpen}>
    <button
      type="button"
      onClick={(e) => {
        e.stopPropagation();
        onToggle();
      }}
      className={`flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-xs text-popover-foreground transition-colors ${
        open ? "bg-accent" : "hover:bg-accent"
      }`}
    >
      <span className="shrink-0 text-muted-foreground">{icon}</span>
      <span className="min-w-0 flex-1 truncate">{label}</span>
      {badge && (
        <span className="shrink-0 font-mono text-[10.5px] text-primary">{badge}</span>
      )}
      <ChevronRight className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
    </button>

    {open && (
      <div
        style={{ width: subWidth }}
        className={`absolute z-50 ${
          openLeft ? "right-full pr-1.5" : "left-full pl-1.5"
        } ${alignBottom ? "bottom-0" : "-top-1"}`}
      >
        <div className="rounded-lg border border-border bg-popover p-1 text-popover-foreground shadow-popover-soft animate-fade-in">
          {children}
        </div>
      </div>
    )}
  </div>
);
