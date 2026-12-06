import React, { useState } from "react";
import {
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Clock,
  Cloud,
  Fingerprint,
  Folder,
  FolderOpen,
  FolderPlus,
  Layers,
  Lock,
  Monitor,
  Package,
  Plus,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  Star,
  Tag,
  Trash2,
  Wand2,
} from "lucide-react";
import type {
  FontCollection,
  FontStats,
  SidebarFilter,
  WatchedFolder,
} from "../types";
import { useI18n } from "../lib/i18n";
import { useFontDrag } from "../lib/fontDrag";
import { cn } from "../lib/utils";
import { Button } from "./ui/button";

interface SidebarProps {
  filter: SidebarFilter;
  onSelectFilter: (f: SidebarFilter) => void;
  stats: FontStats;
  folders: WatchedFolder[];
  collections: FontCollection[];
  onAddFolder: () => void;
  onRescanFolder: (folderId: string, subfolderPath?: string) => void;
  onRemoveFolder: (folderId: string) => void;
  onHoverFolder?: (folder: WatchedFolder | null) => void;
  onContextMenuFolder?: (
    folder: WatchedFolder,
    e: React.MouseEvent,
    subfolder?: { path: string; name: string }
  ) => void;
  excludeSubfolderCountIds?: Set<string>;
  /** External OS drag hovering a watched folder or 2nd-level subfolder path. */
  externalDropTargetPath?: string | null;
  /** Whether an external font drag is currently active over the app window. */
  externalFontDragActive?: boolean;
  onCreateCollection: (name: string) => void;
  onDeleteCollection: (collectionId: string) => void;
  onExportCollection?: (collectionId: string, collectionName: string) => void;
  onOpenFontResolve?: () => void;
  onOpenAudit?: () => void;
  onOpenCuratorWorkbench?: () => void;
  onSyncCloud: () => void;
  syncing: boolean;
  showCloudSync?: boolean;
  showCuratorWorkbench?: boolean;
  width?: number | null;
  asideRef?: React.RefObject<HTMLElement>;
}

export const Sidebar: React.FC<SidebarProps> = ({
  filter,
  onSelectFilter,
  stats,
  folders,
  collections,
  onAddFolder,
  onRescanFolder,
  onRemoveFolder,
  onHoverFolder,
  onContextMenuFolder,
  excludeSubfolderCountIds,
  externalDropTargetPath = null,
  externalFontDragActive = false,
  onCreateCollection,
  onDeleteCollection,
  onExportCollection,
  onOpenFontResolve,
  onOpenAudit,
  onOpenCuratorWorkbench,
  onSyncCloud,
  syncing,
  showCloudSync = false,
  showCuratorWorkbench = false,
  width,
  asideRef,
}) => {
  const { t } = useI18n();
  const fontDrag = useFontDrag();
  const [creatingCol, setCreatingCol] = useState(false);
  const [colName, setColName] = useState("");
  const [collapsedFolders, setCollapsedFolders] = useState<Set<string>>(new Set());

  const toggleFolderCollapsed = (folderId: string) => {
    setCollapsedFolders((prev) => {
      const next = new Set(prev);
      if (next.has(folderId)) next.delete(folderId);
      else next.add(folderId);
      return next;
    });
  };

  const handleCreate = () => {
    const trimmed = colName.trim();
    if (!trimmed) return;
    onCreateCollection(trimmed);
    setColName("");
    setCreatingCol(false);
  };

  const navItems: Array<{
    key: string;
    label: string;
    count: number;
    icon: React.ReactNode;
    filter: SidebarFilter;
  }> = [
    {
      key: "all",
      label: t("sidebar.allFonts"),
      count: stats.total,
      icon: <Layers className="h-3.5 w-3.5" />,
      filter: { kind: "all" },
    },
    {
      key: "recent",
      label: t("sidebar.recent"),
      count: stats.recentCount,
      icon: <Clock className="h-3.5 w-3.5" />,
      filter: { kind: "recent" },
    },
    {
      key: "system",
      label: t("sidebar.systemFonts"),
      count: stats.systemCount,
      icon: <Monitor className="h-3.5 w-3.5" />,
      filter: { kind: "system" },
    },
    {
      key: "activated",
      label: t("sidebar.activatedFonts"),
      count: stats.activatedCount,
      icon: <CheckCircle2 className="h-3.5 w-3.5" />,
      filter: { kind: "activated" },
    },
    {
      key: "favorite",
      label: t("sidebar.favoriteFonts"),
      count: stats.favoriteCount,
      icon: <Star className="h-3.5 w-3.5" />,
      filter: { kind: "favorite" },
    },
    {
      key: "cloud",
      label: t("sidebar.cloudFonts"),
      count: stats.syncedCount,
      icon: <Cloud className="h-3.5 w-3.5" />,
      filter: { kind: "cloud" },
    },
  ];

  const isSelected = (candidate: SidebarFilter) => {
    if (filter.kind !== candidate.kind) return false;
    if (filter.kind === "folder" && candidate.kind === "folder") {
      return (
        filter.folderId === candidate.folderId &&
        (filter.subfolderPath || "") === (candidate.subfolderPath || "")
      );
    }
    if (filter.kind === "collection" && candidate.kind === "collection") {
      return filter.collectionId === candidate.collectionId;
    }
    return true;
  };

  const anyFolderDrag = Boolean(fontDrag || externalFontDragActive);

  return (
    <aside
      ref={asideRef}
      className={cn(
        "flex h-full shrink-0 flex-col bg-surface select-none",
        width == null && "w-fit min-w-[160px] max-w-[232px]"
      )}
      style={width != null ? { width } : undefined}
    >
      <div className="flex-1 overflow-y-auto px-2 py-2 space-y-5">
        {/* Core Library Views */}
        <div>
          <div className="mb-1.5 px-2.5 text-[12px] font-medium uppercase tracking-wider text-muted-foreground/75">
            {t("sidebar.library")}
          </div>
          <div className="space-y-0.5">
            {navItems.map((item) => {
              const active = isSelected(item.filter);
              return (
                <button
                  key={item.key}
                  type="button"
                  onClick={() => onSelectFilter(item.filter)}
                  className={cn(
                    "flex w-full items-center justify-between rounded-lg px-2.5 py-1.5 text-[12.5px] transition-colors",
                    active
                      ? "bg-card font-medium text-foreground shadow-card-rest"
                      : "text-muted-foreground hover:bg-accent/55 hover:text-foreground"
                  )}
                >
                  <span className="flex items-center gap-2 whitespace-nowrap min-w-0">
                    <span className="shrink-0">{item.icon}</span>
                    <span className="truncate">{item.label}</span>
                  </span>
                  <span className="ml-2 shrink-0 text-[12px] tabular-nums text-muted-foreground">
                    {item.count}
                  </span>
                </button>
              );
            })}
          </div>
        </div>

        {/* Watched Folders */}
        <div>
          <div className="mb-1.5 flex items-center justify-between px-2">
            <span className="text-[12px] font-medium uppercase tracking-wider text-muted-foreground/80">
              {t("sidebar.folders")}
            </span>
            <button
              type="button"
              onClick={onAddFolder}
              title={t("sidebar.addFolderTooltip")}
              className="rounded p-0.5 text-muted-foreground hover:bg-accent hover:text-foreground"
            >
              <FolderPlus className="h-3.5 w-3.5" />
            </button>
          </div>

          {folders.length === 0 ? (
            <button
              type="button"
              onClick={onAddFolder}
              className="flex w-full items-center justify-center gap-1.5 rounded-lg bg-muted/55 px-2.5 py-2.5 text-xs text-muted-foreground transition-colors hover:bg-accent/70 hover:text-foreground"
            >
              <FolderPlus className="h-3.5 w-3.5" />
              <span>{t("sidebar.addFolder")}</span>
            </button>
          ) : (
            <div className="space-y-0.5">
              {folders.map((folder) => {
                const candidate: SidebarFilter = {
                  kind: "folder",
                  folderId: folder.id,
                  label: folder.name,
                };
                const active = isSelected(candidate);
                const isBrowser = folder.id.startsWith("browser:");
                const subfolders = folder.subfolders || [];
                const hasSubfolders = subfolders.length > 0;
                const includeSubCount = !excludeSubfolderCountIds?.has(folder.id);
                const displayFontCount = includeSubCount
                  ? folder.fontCount
                  : Math.max(
                      0,
                      folder.fontCount -
                        subfolders.reduce((sum, s) => sum + (s.fontCount ?? 0), 0)
                    );
                const expanded = !collapsedFolders.has(folder.id);
                const dropOver =
                  !isBrowser &&
                  (fontDrag?.overFolder?.targetDir === folder.path ||
                    externalDropTargetPath === folder.path);
                return (
                  <div key={folder.id} className="space-y-0.5">
                    <div
                      data-folder-drop-id={isBrowser ? undefined : folder.id}
                      data-folder-drop-path={isBrowser ? undefined : folder.path}
                      data-folder-drop-name={isBrowser ? undefined : folder.name}
                      onMouseEnter={() =>
                        onHoverFolder?.({ ...folder, fontCount: displayFontCount })
                      }
                      onMouseLeave={() => onHoverFolder?.(null)}
                      onContextMenu={(e) => {
                        e.preventDefault();
                        e.stopPropagation();
                        onContextMenuFolder?.(folder, e);
                      }}
                      className={cn(
                        "group flex items-center justify-between rounded-lg px-2 py-1.5 text-[12.5px] transition-colors",
                        dropOver
                          ? "bg-primary/15 font-medium text-foreground ring-1 ring-primary/65"
                          : active
                            ? "bg-card font-medium text-foreground shadow-card-rest"
                            : "text-muted-foreground hover:bg-accent/55 hover:text-foreground",
                        !isBrowser &&
                          anyFolderDrag &&
                          !dropOver &&
                          "outline-dashed outline-1 -outline-offset-1 outline-primary/35"
                      )}
                    >
                      <div className="flex min-w-0 flex-1 items-center gap-1">
                        {hasSubfolders ? (
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              toggleFolderCollapsed(folder.id);
                            }}
                            title={expanded ? t("sidebar.collapseSubfolders") : t("sidebar.expandSubfolders")}
                            className="inline-flex h-4 w-4 shrink-0 items-center justify-center rounded text-muted-foreground/80 hover:bg-accent hover:text-foreground"
                          >
                            {expanded ? (
                              <ChevronDown className="h-3 w-3" />
                            ) : (
                              <ChevronRight className="h-3 w-3" />
                            )}
                          </button>
                        ) : (
                          <span className="w-1 shrink-0" />
                        )}
                        <button
                          type="button"
                          onClick={() => onSelectFilter(candidate)}
                          title={folder.path}
                          className="flex min-w-0 flex-1 items-center gap-1.5 text-left"
                        >
                          <Folder className="h-3.5 w-3.5 shrink-0 text-amber-500/85" />
                          <span className="truncate">{folder.name}</span>
                          {folder.metadataOnly && (
                            <span
                              title={t("folderCurate.metadataOnlyLabel")}
                              className="shrink-0 text-amber-500"
                            >
                              <Fingerprint className="h-3 w-3" />
                            </span>
                          )}
                        </button>
                      </div>
                      <div className="ml-1.5 flex shrink-0 items-center gap-0.5">
                        <span className="text-[12px] tabular-nums text-muted-foreground group-hover:hidden">
                          {displayFontCount}
                        </span>
                        <button
                          type="button"
                          onClick={() => onRescanFolder(folder.id)}
                          title={t("sidebar.rescanFolder")}
                          className="hidden rounded p-0.5 text-muted-foreground hover:bg-accent hover:text-foreground group-hover:inline-flex"
                        >
                          <RefreshCw className="h-3 w-3" />
                        </button>
                        <button
                          type="button"
                          onClick={() => onRemoveFolder(folder.id)}
                          title={t("sidebar.removeFolder")}
                          className="hidden rounded p-0.5 text-muted-foreground hover:bg-destructive/15 hover:text-destructive group-hover:inline-flex"
                        >
                          <Trash2 className="h-3 w-3" />
                        </button>
                      </div>
                    </div>

                    {hasSubfolders && expanded && (
                      <div className="ml-3.5 space-y-0.5 border-l border-border/70 pl-1.5">
                        {subfolders.map((sub) => {
                          const subLabel = `${folder.name} / ${sub.name}`;
                          const subCandidate: SidebarFilter = {
                            kind: "folder",
                            folderId: folder.id,
                            label: subLabel,
                            subfolderPath: sub.path,
                          };
                          const subActive = isSelected(subCandidate);
                          const subDropOver =
                            !isBrowser &&
                            (fontDrag?.overFolder?.targetDir === sub.path ||
                              externalDropTargetPath === sub.path);
                          return (
                            <div
                              key={sub.path}
                              data-folder-drop-id={isBrowser ? undefined : folder.id}
                              data-folder-drop-path={isBrowser ? undefined : sub.path}
                              data-folder-drop-name={isBrowser ? undefined : subLabel}
                              onMouseEnter={() =>
                                onHoverFolder?.({
                                  ...folder,
                                  name: subLabel,
                                  path: sub.path,
                                  fontCount: sub.fontCount,
                                })
                              }
                              onMouseLeave={() => onHoverFolder?.(null)}
                              onContextMenu={(e) => {
                                e.preventDefault();
                                e.stopPropagation();
                                onContextMenuFolder?.(folder, e, {
                                  path: sub.path,
                                  name: sub.name,
                                });
                              }}
                              className={cn(
                                "group/sub flex items-center justify-between rounded-md px-2 py-1 text-[12px] transition-colors",
                                subDropOver
                                  ? "bg-primary/15 font-medium text-foreground ring-1 ring-primary/65"
                                  : subActive
                                    ? "bg-card font-medium text-foreground shadow-card-rest"
                                    : "text-muted-foreground hover:bg-accent/55 hover:text-foreground",
                                !isBrowser &&
                                  anyFolderDrag &&
                                  !subDropOver &&
                                  "outline-dashed outline-1 -outline-offset-1 outline-primary/30"
                              )}
                            >
                              <button
                                type="button"
                                onClick={() => onSelectFilter(subCandidate)}
                                title={sub.path}
                                className="flex min-w-0 flex-1 items-center gap-1.5 text-left"
                              >
                                <FolderOpen className="h-3 w-3 shrink-0 text-amber-500/70" />
                                <span className="truncate">{sub.name}</span>
                              </button>
                              <div className="ml-1.5 flex shrink-0 items-center gap-0.5">
                                <span className="text-[11.5px] tabular-nums text-muted-foreground group-hover/sub:hidden">
                                  {sub.fontCount ?? 0}
                                </span>
                                <button
                                  type="button"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    onRescanFolder(folder.id, sub.path);
                                  }}
                                  title={t("folderCtx.rescanSubfolder")}
                                  className="hidden rounded p-0.5 text-muted-foreground hover:bg-accent hover:text-foreground group-hover/sub:inline-flex"
                                >
                                  <RefreshCw className="h-3 w-3" />
                                </button>
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>

        {/* Custom Collections */}
        <div>
          <div className="mb-1.5 flex items-center justify-between px-2">
            <span className="text-[12px] font-medium uppercase tracking-wider text-muted-foreground/80">
              {t("sidebar.collections")}
            </span>
            <button
              type="button"
              onClick={() => setCreatingCol((v) => !v)}
              title={t("sidebar.newCollection")}
              className="rounded p-0.5 text-muted-foreground hover:bg-accent hover:text-foreground"
            >
              <Plus className="h-3.5 w-3.5" />
            </button>
          </div>

          {creatingCol && (
            <div className="mb-2 flex items-center gap-1.5 px-1">
              <input
                autoFocus
                value={colName}
                onChange={(e) => setColName(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") handleCreate();
                  if (e.key === "Escape") setCreatingCol(false);
                }}
                placeholder={t("sidebar.collectionPlaceholder")}
                className="h-7 flex-1 rounded-lg bg-background/85 px-2.5 text-xs text-foreground focus:outline-none focus:ring-2 focus:ring-primary/25"
              />
              <Button size="sm" onClick={handleCreate}>
                {t("common.confirm")}
              </Button>
            </div>
          )}

          {collections.length === 0 ? (
            <div className="flex">
              <div className="w-0 min-w-full px-2.5 py-1 text-[12px] text-muted-foreground/65 leading-relaxed">
                {t("sidebar.collectionEmpty")}
              </div>
            </div>
          ) : (
            <div className="space-y-1">
              {collections.map((col) => {
                const candidate: SidebarFilter = {
                  kind: "collection",
                  collectionId: col.id,
                  label: col.name,
                };
                const active = isSelected(candidate);
                const dropOver = fontDrag?.overCollectionId === col.id;
                return (
                  <div
                    key={col.id}
                    data-collection-drop={col.id}
                    className={cn(
                      "group flex items-center justify-between rounded-lg px-2.5 py-1.5 text-[12.5px] transition-colors",
                      dropOver
                        ? "bg-primary/15 font-medium text-foreground ring-1 ring-primary/60"
                        : active
                          ? "bg-card font-medium text-foreground shadow-card-rest"
                          : "text-muted-foreground hover:bg-accent/55 hover:text-foreground",
                      fontDrag && !dropOver && "outline-dashed outline-1 -outline-offset-1 outline-primary/35"
                    )}
                  >
                    <button
                      type="button"
                      onClick={() => onSelectFilter(candidate)}
                      className="flex min-w-0 flex-1 items-center gap-2 text-left"
                    >
                      <Tag className="h-3.5 w-3.5 shrink-0 text-primary" />
                      <span className="truncate">{col.name}</span>
                    </button>
                    <div className="ml-2 flex shrink-0 items-center gap-0.5">
                      <span className="text-[12px] tabular-nums text-muted-foreground group-hover:hidden">
                        {col.fontCount}
                      </span>
                      {onExportCollection && (
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            onExportCollection(col.id, col.name);
                          }}
                          title={t("sidebar.exportZip")}
                          className="hidden rounded p-0.5 text-muted-foreground hover:bg-primary/15 hover:text-primary group-hover:inline-flex"
                        >
                          <Package className="h-3 w-3" />
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => onDeleteCollection(col.id)}
                        title={t("sidebar.deleteCollection")}
                        className="hidden rounded p-0.5 text-muted-foreground hover:bg-destructive/15 hover:text-destructive group-hover:inline-flex"
                      >
                        <Trash2 className="h-3 w-3" />
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>

      {/* Bottom Status Cards */}
      <div className="px-2.5 pb-2.5 pt-1 space-y-1">
        {onOpenFontResolve && (
          <button
            type="button"
            onClick={onOpenFontResolve}
            title={t("title.resolveTooltip")}
            className="flex w-full items-center justify-between gap-2 rounded-lg bg-background/45 px-2.5 py-1.5 text-left text-xs text-muted-foreground transition-colors hover:bg-card/85 hover:text-foreground"
          >
            <span className="flex items-center gap-2 whitespace-nowrap min-w-0">
              <Wand2 className="h-3.5 w-3.5 shrink-0" />
              <span className="truncate">{t("title.resolve")}</span>
            </span>
          </button>
        )}

        {onOpenAudit && (
          <button
            type="button"
            onClick={onOpenAudit}
            className="flex w-full items-center justify-between gap-2 rounded-lg bg-background/45 px-2.5 py-1.5 text-left text-xs text-muted-foreground transition-colors hover:bg-card/85 hover:text-foreground"
          >
            <span className="flex items-center gap-2 whitespace-nowrap min-w-0">
              <ShieldAlert className="h-3.5 w-3.5 shrink-0" />
              <span className="truncate">{t("sidebar.audit")}</span>
            </span>
          </button>
        )}

        {showCuratorWorkbench && onOpenCuratorWorkbench && (
          <button
            type="button"
            onClick={onOpenCuratorWorkbench}
            className="flex w-full items-center justify-between gap-2 rounded-lg bg-primary/10 px-2.5 py-1.5 text-left text-xs font-medium text-primary transition-colors hover:bg-primary/18"
          >
            <span className="flex items-center gap-2 whitespace-nowrap min-w-0">
              <ShieldCheck className="h-3.5 w-3.5 shrink-0" />
              <span className="truncate">{t("sidebar.curator")}</span>
            </span>
          </button>
        )}

        {(stats.publicRestrictedCount ?? 0) > 0 && (
          <div
            title={t("sidebar.publicRestrictedHint")}
            className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-xs text-muted-foreground"
          >
            <Lock className="h-3.5 w-3.5 shrink-0" />
            <span className="truncate">
              {t("sidebar.publicRestricted", { count: stats.publicRestrictedCount ?? 0 })}
            </span>
          </div>
        )}

        {showCloudSync && (
          <button
            type="button"
            onClick={onSyncCloud}
            disabled={syncing}
            className="flex w-full items-center justify-between gap-3 rounded-lg bg-background/45 px-2.5 py-1.5 text-left text-xs text-muted-foreground transition-colors hover:bg-card/85 hover:text-foreground"
          >
            <span className="flex items-center gap-2 whitespace-nowrap min-w-0">
              <Cloud className={`h-3.5 w-3.5 shrink-0 ${syncing ? "animate-pulse text-foreground" : ""}`} />
              <span className="truncate">{syncing ? t("sidebar.r2Syncing") : t("sidebar.r2Backup")}</span>
            </span>
            <span className="shrink-0 text-[12px] tabular-nums opacity-75">
              {stats.syncedCount}/{stats.total}
            </span>
          </button>
        )}
      </div>
    </aside>
  );
};
