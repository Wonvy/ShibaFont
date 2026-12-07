import React, { useEffect, useRef, useState } from "react";
import {
  ArrowDown,
  ArrowUp,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Clock,
  Cloud,
  Fingerprint,
  Folder,
  FolderOpen,
  FolderPlus,
  HardDrive,
  Layers,
  Monitor,
  Package,
  Pencil,
  Pin,
  PinOff,
  Plus,
  PowerOff,
  RefreshCw,
  Settings,
  ShieldAlert,
  ShieldCheck,
  Star,
  Tag,
  Trash2,
  X,
  Zap,
} from "lucide-react";
import type {
  FontCollection,
  FontStats,
  SidebarFilter,
  WatchedFolder,
} from "../types";
import { useI18n } from "../lib/i18n";
import { useFontDrag } from "../lib/fontDrag";
import {
  COLLECTION_COLOR_PRESETS,
  normalizeCollectionColor,
} from "../lib/collectionColors";
import { cn } from "../lib/utils";
import { Button } from "./ui/button";

/** Circle with a clean missing notch symbolizing missing glyphs ("缺字匹配"). */
const NotchedCircleIcon: React.FC<{ className?: string }> = ({ className }) => (
  <svg
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="2"
    strokeLinecap="round"
    strokeLinejoin="round"
    className={className}
    aria-hidden="true"
  >
    <path d="M20.69 9.67A9 9 0 1 1 14.33 3.31" />
  </svg>
);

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
  onCreateCollection: (name: string, color?: string | null) => void;
  onUpdateCollection?: (collectionId: string, name: string, color?: string | null) => void;
  onTogglePinCollection?: (collectionId: string, pinned: boolean) => void;
  onReorderCollections?: (orderedIds: string[]) => void;
  onDeleteCollection: (collectionId: string) => void;
  onExportCollection?: (collectionId: string, collectionName: string) => void;
  onBatchActivateCollection?: (
    collectionId: string,
    collectionName: string,
    activated: boolean
  ) => void;
  onOpenFontResolve?: () => void;
  onOpenAudit?: () => void;
  onOpenSettings?: () => void;
  onOpenFontMigration?: () => void;
  onOpenCuratorWorkbench?: () => void;
  curatorActive?: boolean;
  onSyncCloud: () => void;
  syncing: boolean;
  showCloudSync?: boolean;
  showCuratorWorkbench?: boolean;
  collapsed?: boolean;
  onToggleCollapse?: () => void;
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
  onUpdateCollection,
  onTogglePinCollection,
  onReorderCollections,
  onDeleteCollection,
  onExportCollection,
  onBatchActivateCollection,
  onOpenFontResolve,
  onOpenAudit,
  onOpenSettings,
  onOpenFontMigration,
  onOpenCuratorWorkbench,
  curatorActive = false,
  onSyncCloud,
  syncing,
  showCloudSync = false,
  showCuratorWorkbench = false,
  collapsed = false,
  onToggleCollapse,
  width,
  asideRef,
}) => {
  const { t } = useI18n();
  const fontDrag = useFontDrag();
  const [creatingCol, setCreatingCol] = useState(false);
  const [colName, setColName] = useState("");
  const [colColor, setColColor] = useState<string | null>(null);
  const [editingCol, setEditingCol] = useState<{
    id: string;
    name: string;
    color: string | null;
  } | null>(null);
  const [colCtx, setColCtx] = useState<{
    col: FontCollection;
    x: number;
    y: number;
  } | null>(null);
  const colCtxRef = useRef<HTMLDivElement>(null);
  const [colDrag, setColDrag] = useState<{
    id: string;
    pinned: boolean;
    overId: string | null;
    position: "before" | "after";
  } | null>(null);
  const colDragJustEndedRef = useRef(false);

  const moveCollectionByDelta = (col: FontCollection, delta: -1 | 1) => {
    if (!onReorderCollections) return;
    const isPinned = Boolean(col.pinned);
    const sameGroup = collections.filter((c) => Boolean(c.pinned) === isPinned);
    const otherGroup = collections.filter((c) => Boolean(c.pinned) !== isPinned);
    const idx = sameGroup.findIndex((c) => c.id === col.id);
    const targetIdx = idx + delta;
    if (idx < 0 || targetIdx < 0 || targetIdx >= sameGroup.length) return;
    const nextGroup = [...sameGroup];
    const [moved] = nextGroup.splice(idx, 1);
    nextGroup.splice(targetIdx, 0, moved);
    const combined = isPinned ? [...nextGroup, ...otherGroup] : [...otherGroup, ...nextGroup];
    onReorderCollections(combined.map((c) => c.id));
  };

  const startCollectionDrag = (col: FontCollection, e: React.MouseEvent) => {
    if (e.button !== 0 || !onReorderCollections || fontDrag) return;
    const target = e.target as HTMLElement;
    if (target.closest("input, textarea, [data-no-col-drag]")) return;
    const isPinned = Boolean(col.pinned);
    const sameGroup = collections.filter((c) => Boolean(c.pinned) === isPinned);
    if (sameGroup.length < 2) return;

    const startY = e.clientY;
    let active = false;
    let latestOverId: string | null = null;
    let latestPos: "before" | "after" = "before";

    const onMove = (ev: MouseEvent) => {
      if (!active && Math.abs(ev.clientY - startY) < 5) return;
      active = true;
      const els = document.elementsFromPoint(ev.clientX, ev.clientY);
      let hitRow: HTMLElement | null = null;
      for (const el of els) {
        const row = (el as HTMLElement).closest?.("[data-collection-row]") as HTMLElement | null;
        if (row) {
          hitRow = row;
          break;
        }
      }
      if (hitRow) {
        const hitId = hitRow.getAttribute("data-collection-row");
        const hitPinned = hitRow.getAttribute("data-collection-pinned") === "1";
        if (hitId && hitPinned === isPinned) {
          const rect = hitRow.getBoundingClientRect();
          latestOverId = hitId;
          latestPos = ev.clientY < rect.top + rect.height / 2 ? "before" : "after";
          setColDrag({ id: col.id, pinned: isPinned, overId: latestOverId, position: latestPos });
          return;
        }
      }
      latestOverId = null;
      setColDrag({ id: col.id, pinned: isPinned, overId: null, position: "before" });
    };

    const onUp = () => {
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
      if (active) {
        colDragJustEndedRef.current = true;
        window.setTimeout(() => {
          colDragJustEndedRef.current = false;
        }, 0);
        if (latestOverId && latestOverId !== col.id) {
          const otherGroup = collections.filter((c) => Boolean(c.pinned) !== isPinned);
          const nextGroup = sameGroup.filter((c) => c.id !== col.id);
          const targetIdx = nextGroup.findIndex((c) => c.id === latestOverId);
          if (targetIdx >= 0) {
            const insertAt = latestPos === "before" ? targetIdx : targetIdx + 1;
            nextGroup.splice(insertAt, 0, col);
            const combined = isPinned
              ? [...nextGroup, ...otherGroup]
              : [...otherGroup, ...nextGroup];
            onReorderCollections(combined.map((c) => c.id));
          }
        }
      }
      setColDrag(null);
    };

    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
  };

  useEffect(() => {
    if (!colCtx) return;
    const onDown = (e: MouseEvent) => {
      if (colCtxRef.current && !colCtxRef.current.contains(e.target as Node)) {
        setColCtx(null);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setColCtx(null);
    };
    window.addEventListener("mousedown", onDown);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("mousedown", onDown);
      window.removeEventListener("keydown", onKey);
    };
  }, [colCtx]);
  const [collapsedFolders, setCollapsedFolders] = useState<Set<string>>(new Set());
  const [collapsedSections, setCollapsedSections] = useState<{
    library: boolean;
    folders: boolean;
    collections: boolean;
  }>(() => {
    try {
      const raw = JSON.parse(
        window.localStorage.getItem("shibafont_sidebar_sections") || "{}"
      );
      return {
        library: Boolean(raw.library),
        folders: Boolean(raw.folders),
        collections: Boolean(raw.collections),
      };
    } catch {
      return { library: false, folders: false, collections: false };
    }
  });

  const toggleSection = (key: "library" | "folders" | "collections") => {
    setCollapsedSections((prev) => {
      const next = { ...prev, [key]: !prev[key] };
      try {
        window.localStorage.setItem("shibafont_sidebar_sections", JSON.stringify(next));
      } catch {
        /* ignore storage errors */
      }
      return next;
    });
  };
  const [collapsedTip, setCollapsedTip] = useState<{
    label: string;
    count?: string | number;
    top: number;
    left: number;
  } | null>(null);

  useEffect(() => {
    if (!collapsed) setCollapsedTip(null);
  }, [collapsed]);

  const showCollapsedTip = (
    el: HTMLElement,
    label: string,
    count?: string | number
  ) => {
    const r = el.getBoundingClientRect();
    setCollapsedTip({
      label,
      count,
      top: r.top + r.height / 2,
      left: r.right + 8,
    });
  };
  const hideCollapsedTip = () => setCollapsedTip(null);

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
    onCreateCollection(trimmed, colColor);
    setColName("");
    setColColor(null);
    setCreatingCol(false);
  };

  const handleSaveEditCol = () => {
    if (!editingCol || !onUpdateCollection) return;
    const trimmed = editingCol.name.trim();
    if (!trimmed) return;
    onUpdateCollection(editingCol.id, trimmed, editingCol.color);
    setEditingCol(null);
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
    if (curatorActive) return false;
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

  if (collapsed) {
    return (
      <aside
        ref={asideRef}
        onMouseLeave={hideCollapsedTip}
        className="flex h-full w-[52px] shrink-0 flex-col items-center bg-surface py-2 select-none"
      >
        {/* Expand sidebar button */}
        {onToggleCollapse && (
          <button
            type="button"
            onClick={() => {
              hideCollapsedTip();
              onToggleCollapse();
            }}
            onMouseEnter={(e) => showCollapsedTip(e.currentTarget, t("sidebar.expand"))}
            onMouseLeave={hideCollapsedTip}
            aria-label={t("sidebar.expand")}
            className="mb-2 inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-muted-foreground transition-colors hover:bg-accent/70 hover:text-foreground"
          >
            <ChevronRight className="h-4 w-4" />
          </button>
        )}

        <div
          onScroll={hideCollapsedTip}
          className="flex w-full flex-1 flex-col items-center gap-1 overflow-y-auto px-1.5"
        >
          {/* Core Library Views */}
          {navItems.map((item) => {
            const active = isSelected(item.filter);
            return (
              <button
                key={item.key}
                type="button"
                onClick={() => onSelectFilter(item.filter)}
                onMouseEnter={(e) =>
                  showCollapsedTip(e.currentTarget, item.label, item.count)
                }
                onMouseLeave={hideCollapsedTip}
                aria-label={`${item.label} (${item.count})`}
                className={cn(
                  "inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg transition-colors",
                  active
                    ? "bg-card text-foreground shadow-card-rest"
                    : "text-muted-foreground hover:bg-accent/55 hover:text-foreground"
                )}
              >
                {item.icon}
              </button>
            );
          })}

          <div className="my-1.5 h-px w-6 shrink-0 bg-border/70" />

          {/* Watched Folders */}
          {folders.map((folder) => {
            const candidate: SidebarFilter = {
              kind: "folder",
              folderId: folder.id,
              label: folder.name,
            };
            const active =
              !curatorActive &&
              filter.kind === "folder" &&
              filter.folderId === folder.id;
            const isBrowser = folder.id.startsWith("browser:");
            const subfolders = folder.subfolders || [];
            const includeSubCount = !excludeSubfolderCountIds?.has(folder.id);
            const displayFontCount = includeSubCount
              ? folder.fontCount
              : Math.max(
                  0,
                  folder.fontCount -
                    subfolders.reduce((sum, s) => sum + (s.fontCount ?? 0), 0)
                );
            const dropOver =
              !isBrowser &&
              (fontDrag?.overFolder?.targetDir === folder.path ||
                externalDropTargetPath === folder.path);
            return (
              <button
                key={folder.id}
                type="button"
                data-folder-drop-id={isBrowser ? undefined : folder.id}
                data-folder-drop-path={isBrowser ? undefined : folder.path}
                data-folder-drop-name={isBrowser ? undefined : folder.name}
                onClick={() => onSelectFilter(candidate)}
                onMouseEnter={(e) => {
                  onHoverFolder?.({ ...folder, fontCount: displayFontCount });
                  showCollapsedTip(e.currentTarget, folder.name, displayFontCount);
                }}
                onMouseLeave={() => {
                  onHoverFolder?.(null);
                  hideCollapsedTip();
                }}
                onContextMenu={(e) => {
                  e.preventDefault();
                  e.stopPropagation();
                  hideCollapsedTip();
                  onContextMenuFolder?.(folder, e);
                }}
                aria-label={`${folder.name} (${displayFontCount})`}
                className={cn(
                  "inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg transition-colors",
                  dropOver
                    ? "bg-primary/15 text-foreground ring-1 ring-primary/65"
                    : active
                      ? "bg-card text-foreground shadow-card-rest"
                      : "text-muted-foreground hover:bg-accent/55 hover:text-foreground",
                  !isBrowser &&
                    anyFolderDrag &&
                    !dropOver &&
                    "outline-dashed outline-1 -outline-offset-1 outline-primary/35"
                )}
              >
                <Folder className="h-4 w-4 text-amber-500/85" />
              </button>
            );
          })}

          <button
            type="button"
            onClick={() => {
              hideCollapsedTip();
              onAddFolder();
            }}
            onMouseEnter={(e) =>
              showCollapsedTip(e.currentTarget, t("sidebar.addFolderTooltip"))
            }
            onMouseLeave={hideCollapsedTip}
            aria-label={t("sidebar.addFolderTooltip")}
            className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-muted-foreground/80 transition-colors hover:bg-accent/55 hover:text-foreground"
          >
            <FolderPlus className="h-3.5 w-3.5" />
          </button>

          <div className="my-1.5 h-px w-6 shrink-0 bg-border/70" />

          {/* Custom Collections */}
          {collections.map((col) => {
            const candidate: SidebarFilter = {
              kind: "collection",
              collectionId: col.id,
              label: col.name,
            };
            const active = isSelected(candidate);
            const dropOver = fontDrag?.overCollectionId === col.id;
            const dotColor = normalizeCollectionColor(col.color);
            return (
              <button
                key={col.id}
                type="button"
                data-collection-drop={col.id}
                onClick={() => onSelectFilter(candidate)}
                onMouseEnter={(e) =>
                  showCollapsedTip(e.currentTarget, col.name, col.fontCount)
                }
                onMouseLeave={hideCollapsedTip}
                aria-label={`${col.name} (${col.fontCount})`}
                className={cn(
                  "inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg transition-colors",
                  dropOver
                    ? "bg-primary/15 text-foreground ring-1 ring-primary/60"
                    : active
                      ? "bg-card text-foreground shadow-card-rest"
                      : "text-muted-foreground hover:bg-accent/55 hover:text-foreground",
                  fontDrag &&
                    !dropOver &&
                    "outline-dashed outline-1 -outline-offset-1 outline-primary/35"
                )}
              >
                {dotColor ? (
                  <span
                    className="h-3 w-3 rounded-full"
                    style={{ backgroundColor: dotColor }}
                  />
                ) : (
                  <Tag className="h-3.5 w-3.5 text-primary" />
                )}
              </button>
            );
          })}

          <button
            type="button"
            onClick={() => {
              hideCollapsedTip();
              onToggleCollapse?.();
              setEditingCol(null);
              setCreatingCol(true);
            }}
            onMouseEnter={(e) =>
              showCollapsedTip(e.currentTarget, t("sidebar.newCollection"))
            }
            onMouseLeave={hideCollapsedTip}
            aria-label={t("sidebar.newCollection")}
            className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-muted-foreground/80 transition-colors hover:bg-accent/55 hover:text-foreground"
          >
            <Plus className="h-3.5 w-3.5" />
          </button>
        </div>

        {/* Bottom Tool Icons */}
        <div className="flex w-full shrink-0 flex-col items-center gap-1 pt-2">
          {onOpenFontResolve && (
            <button
              type="button"
              onClick={() => {
                hideCollapsedTip();
                onOpenFontResolve();
              }}
              onMouseEnter={(e) => showCollapsedTip(e.currentTarget, t("title.resolve"))}
              onMouseLeave={hideCollapsedTip}
              aria-label={t("title.resolve")}
              className="inline-flex h-8 w-8 items-center justify-center rounded-lg bg-background/45 text-muted-foreground transition-colors hover:bg-card/85 hover:text-foreground"
            >
              <NotchedCircleIcon className="h-3.5 w-3.5" />
            </button>
          )}
          {onOpenAudit && (
            <button
              type="button"
              onClick={() => {
                hideCollapsedTip();
                onOpenAudit();
              }}
              onMouseEnter={(e) => showCollapsedTip(e.currentTarget, t("sidebar.audit"))}
              onMouseLeave={hideCollapsedTip}
              aria-label={t("sidebar.audit")}
              className="inline-flex h-8 w-8 items-center justify-center rounded-lg bg-background/45 text-muted-foreground transition-colors hover:bg-card/85 hover:text-foreground"
            >
              <ShieldAlert className="h-3.5 w-3.5" />
            </button>
          )}
          {onOpenFontMigration && (
            <button
              type="button"
              onClick={() => {
                hideCollapsedTip();
                onOpenFontMigration();
              }}
              onMouseEnter={(e) =>
                showCollapsedTip(e.currentTarget, t("sidebar.fontMigration"))
              }
              onMouseLeave={hideCollapsedTip}
              aria-label={t("sidebar.fontMigration")}
              className="inline-flex h-8 w-8 items-center justify-center rounded-lg bg-background/45 text-muted-foreground transition-colors hover:bg-card/85 hover:text-foreground"
            >
              <HardDrive className="h-3.5 w-3.5" />
            </button>
          )}
          {onOpenSettings && (
            <button
              type="button"
              onClick={() => {
                hideCollapsedTip();
                onOpenSettings();
              }}
              onMouseEnter={(e) =>
                showCollapsedTip(e.currentTarget, t("title.settingsShort"))
              }
              onMouseLeave={hideCollapsedTip}
              aria-label={t("title.settingsTooltip")}
              className="inline-flex h-8 w-8 items-center justify-center rounded-lg bg-background/45 text-muted-foreground transition-colors hover:bg-card/85 hover:text-foreground"
            >
              <Settings className="h-3.5 w-3.5" />
            </button>
          )}
          {showCuratorWorkbench && onOpenCuratorWorkbench && (
            <button
              type="button"
              onClick={() => {
                hideCollapsedTip();
                onOpenCuratorWorkbench();
              }}
              onMouseEnter={(e) => showCollapsedTip(e.currentTarget, t("sidebar.curator"))}
              onMouseLeave={hideCollapsedTip}
              aria-current={curatorActive ? "page" : undefined}
              aria-label={t("sidebar.curator")}
              className={cn(
                "inline-flex h-8 w-8 items-center justify-center rounded-lg transition-colors",
                curatorActive
                  ? "bg-primary/18 text-primary ring-1 ring-primary/35"
                  : "bg-primary/10 text-primary hover:bg-primary/18"
              )}
            >
              <ShieldCheck className="h-3.5 w-3.5" />
            </button>
          )}
          {showCloudSync && (
            <button
              type="button"
              onClick={() => {
                hideCollapsedTip();
                onSyncCloud();
              }}
              onMouseEnter={(e) =>
                showCollapsedTip(
                  e.currentTarget,
                  syncing ? t("sidebar.r2Syncing") : t("sidebar.r2Backup"),
                  `${stats.syncedCount}/${stats.total}`
                )
              }
              onMouseLeave={hideCollapsedTip}
              disabled={syncing}
              aria-label={`${syncing ? t("sidebar.r2Syncing") : t("sidebar.r2Backup")} (${stats.syncedCount}/${stats.total})`}
              className="inline-flex h-8 w-8 items-center justify-center rounded-lg bg-background/45 text-muted-foreground transition-colors hover:bg-card/85 hover:text-foreground"
            >
              <Cloud className={`h-3.5 w-3.5 ${syncing ? "animate-pulse text-foreground" : ""}`} />
            </button>
          )}
        </div>

        {collapsedTip && (
          <div
            style={{ top: collapsedTip.top, left: collapsedTip.left }}
            className="pointer-events-none fixed z-[70] flex -translate-y-1/2 items-center gap-1.5 whitespace-nowrap rounded-lg border border-border/70 bg-popover/95 px-2.5 py-1 text-[12px] font-medium text-popover-foreground shadow-popover-soft backdrop-blur-md"
          >
            <span>{collapsedTip.label}</span>
            {collapsedTip.count !== undefined && (
              <span className="font-mono text-[11px] font-normal text-muted-foreground tabular-nums">
                {collapsedTip.count}
              </span>
            )}
          </div>
        )}
      </aside>
    );
  }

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
          <div
            className={cn(
              "flex items-center justify-between px-1.5",
              !collapsedSections.library && "mb-1.5"
            )}
          >
            <button
              type="button"
              onClick={() => toggleSection("library")}
              aria-expanded={!collapsedSections.library}
              className="flex min-w-0 flex-1 items-center gap-1 rounded px-1 py-0.5 text-left text-[12px] font-medium uppercase tracking-wider text-muted-foreground/75 transition-colors hover:text-foreground"
            >
              {collapsedSections.library ? (
                <ChevronRight className="h-3 w-3 shrink-0 opacity-75" />
              ) : (
                <ChevronDown className="h-3 w-3 shrink-0 opacity-75" />
              )}
              <span className="truncate">{t("sidebar.library")}</span>
              {collapsedSections.library && (
                <span className="ml-1 font-mono text-[11px] font-normal tabular-nums text-muted-foreground/65">
                  {stats.total}
                </span>
              )}
            </button>
            {onToggleCollapse && (
              <button
                type="button"
                onClick={onToggleCollapse}
                title={t("sidebar.collapse")}
                className="rounded p-0.5 text-muted-foreground/75 transition-colors hover:bg-accent hover:text-foreground"
              >
                <ChevronLeft className="h-3.5 w-3.5" />
              </button>
            )}
          </div>
          {!collapsedSections.library && (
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
          )}
        </div>

        {/* Watched Folders */}
        <div>
          <div
            className={cn(
              "flex items-center justify-between px-1.5",
              !collapsedSections.folders && "mb-1.5"
            )}
          >
            <button
              type="button"
              onClick={() => toggleSection("folders")}
              aria-expanded={!collapsedSections.folders}
              className="flex min-w-0 flex-1 items-center gap-1 rounded px-1 py-0.5 text-left text-[12px] font-medium uppercase tracking-wider text-muted-foreground/80 transition-colors hover:text-foreground"
            >
              {collapsedSections.folders ? (
                <ChevronRight className="h-3 w-3 shrink-0 opacity-75" />
              ) : (
                <ChevronDown className="h-3 w-3 shrink-0 opacity-75" />
              )}
              <span className="truncate">{t("sidebar.folders")}</span>
              {collapsedSections.folders && folders.length > 0 && (
                <span className="ml-1 font-mono text-[11px] font-normal tabular-nums text-muted-foreground/65">
                  {folders.length}
                </span>
              )}
            </button>
            <button
              type="button"
              onClick={onAddFolder}
              title={t("sidebar.addFolderTooltip")}
              className="rounded p-0.5 text-muted-foreground hover:bg-accent hover:text-foreground"
            >
              <FolderPlus className="h-3.5 w-3.5" />
            </button>
          </div>

          {!collapsedSections.folders && (
            folders.length === 0 ? (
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
                          onClick={(e) => {
                            e.stopPropagation();
                            onRescanFolder(folder.id);
                          }}
                          title={t("sidebar.rescanFolder")}
                          className="hidden rounded p-0.5 text-muted-foreground hover:bg-accent hover:text-foreground group-hover:inline-flex"
                        >
                          <RefreshCw className="h-3 w-3" />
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
          ))}
        </div>

        {/* Custom Collections */}
        <div>
          <div
            className={cn(
              "flex items-center justify-between px-1.5",
              !collapsedSections.collections && "mb-1.5"
            )}
          >
            <button
              type="button"
              onClick={() => toggleSection("collections")}
              aria-expanded={!collapsedSections.collections}
              className="flex min-w-0 flex-1 items-center gap-1 rounded px-1 py-0.5 text-left text-[12px] font-medium uppercase tracking-wider text-muted-foreground/80 transition-colors hover:text-foreground"
            >
              {collapsedSections.collections ? (
                <ChevronRight className="h-3 w-3 shrink-0 opacity-75" />
              ) : (
                <ChevronDown className="h-3 w-3 shrink-0 opacity-75" />
              )}
              <span className="truncate">{t("sidebar.collections")}</span>
              {collapsedSections.collections && collections.length > 0 && (
                <span className="ml-1 font-mono text-[11px] font-normal tabular-nums text-muted-foreground/65">
                  {collections.length}
                </span>
              )}
            </button>
            <button
              type="button"
              onClick={() => {
                setEditingCol(null);
                if (collapsedSections.collections) {
                  setCollapsedSections((prev) => {
                    const next = { ...prev, collections: false };
                    try {
                      window.localStorage.setItem(
                        "shibafont_sidebar_sections",
                        JSON.stringify(next)
                      );
                    } catch {
                      /* ignore */
                    }
                    return next;
                  });
                  setCreatingCol(true);
                  return;
                }
                setCreatingCol((v) => {
                  if (v) setColColor(null);
                  return !v;
                });
              }}
              title={t("sidebar.newCollection")}
              className="rounded p-0.5 text-muted-foreground hover:bg-accent hover:text-foreground"
            >
              <Plus className="h-3.5 w-3.5" />
            </button>
          </div>

          {!collapsedSections.collections && (
            <>
          {creatingCol && (
            <div className="mb-2 rounded-lg bg-background/60 p-1.5 space-y-1.5">
              <div className="flex items-center gap-1">
                <input
                  autoFocus
                  value={colName}
                  onChange={(e) => setColName(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") handleCreate();
                    if (e.key === "Escape") {
                      setCreatingCol(false);
                      setColColor(null);
                    }
                  }}
                  placeholder={t("sidebar.collectionPlaceholder")}
                  className="h-7 min-w-0 flex-1 rounded-md bg-background/90 px-2 text-xs text-foreground focus:outline-none focus:ring-2 focus:ring-primary/25"
                />
                <Button size="sm" onClick={handleCreate} className="h-7 px-2 text-xs">
                  {t("common.confirm")}
                </Button>
              </div>
              <CollectionColorSwatches
                value={colColor}
                onChange={setColColor}
                defaultTitle={t("sidebar.collectionColorDefault")}
              />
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
              {collections.map((col, idx) => {
                const showPinnedDivider =
                  idx > 0 && Boolean(collections[idx - 1]?.pinned) && !col.pinned;
                const candidate: SidebarFilter = {
                  kind: "collection",
                  collectionId: col.id,
                  label: col.name,
                };
                const active = isSelected(candidate);
                const dropOver = fontDrag?.overCollectionId === col.id;
                const dotColor = normalizeCollectionColor(col.color);
                const isEditing = editingCol?.id === col.id;

                if (isEditing && editingCol) {
                  return (
                    <div
                      key={col.id}
                      className="rounded-lg bg-card p-1.5 space-y-1.5 shadow-card-rest ring-1 ring-primary/35"
                    >
                      <div className="flex items-center gap-1">
                        <input
                          autoFocus
                          value={editingCol.name}
                          onChange={(e) =>
                            setEditingCol({ ...editingCol, name: e.target.value })
                          }
                          onKeyDown={(e) => {
                            if (e.key === "Enter") {
                              e.preventDefault();
                              handleSaveEditCol();
                            } else if (e.key === "Escape") {
                              e.preventDefault();
                              setEditingCol(null);
                            }
                          }}
                          placeholder={t("sidebar.collectionPlaceholder")}
                          className="h-6.5 min-w-0 flex-1 rounded-md bg-background px-2 text-xs text-foreground focus:outline-none focus:ring-2 focus:ring-primary/25"
                        />
                        <button
                          type="button"
                          disabled={!editingCol.name.trim()}
                          onClick={handleSaveEditCol}
                          title={t("common.save")}
                          className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-md text-primary hover:bg-primary/10 disabled:opacity-35"
                        >
                          <Check className="h-3.5 w-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={() => setEditingCol(null)}
                          title={t("common.cancel")}
                          className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-accent"
                        >
                          <X className="h-3.5 w-3.5" />
                        </button>
                      </div>
                      <CollectionColorSwatches
                        value={editingCol.color}
                        onChange={(next) =>
                          setEditingCol({ ...editingCol, color: next })
                        }
                        defaultTitle={t("sidebar.collectionColorDefault")}
                      />
                    </div>
                  );
                }

                const isColDragging = colDrag?.id === col.id;
                const isColDropBefore =
                  colDrag &&
                  colDrag.id !== col.id &&
                  colDrag.overId === col.id &&
                  colDrag.position === "before";
                const isColDropAfter =
                  colDrag &&
                  colDrag.id !== col.id &&
                  colDrag.overId === col.id &&
                  colDrag.position === "after";

                return (
                  <React.Fragment key={col.id}>
                    {showPinnedDivider && (
                      <div className="mx-2 my-1 h-px bg-border/55" />
                    )}
                    <div
                      data-collection-drop={col.id}
                      data-collection-row={col.id}
                      data-collection-pinned={col.pinned ? "1" : "0"}
                      onMouseDown={(e) => startCollectionDrag(col, e)}
                      onContextMenu={(e) => {
                        e.preventDefault();
                        e.stopPropagation();
                        setColCtx({ col, x: e.clientX, y: e.clientY });
                      }}
                      className={cn(
                        "group flex items-center justify-between rounded-lg px-2.5 py-1.5 text-[12.5px] transition-all duration-150",
                        isColDragging && "scale-[0.98] bg-accent/40 opacity-45",
                        isColDropBefore && "shadow-[inset_0_2px_0_0_hsl(var(--primary))]",
                        isColDropAfter && "shadow-[inset_0_-2px_0_0_hsl(var(--primary))]",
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
                      onClick={() => {
                        if (colDragJustEndedRef.current) return;
                        onSelectFilter(candidate);
                      }}
                      onDoubleClick={() => {
                        if (!onUpdateCollection) return;
                        setCreatingCol(false);
                        setEditingCol({
                          id: col.id,
                          name: col.name,
                          color: normalizeCollectionColor(col.color),
                        });
                      }}
                      className="flex min-w-0 flex-1 items-center gap-2 text-left"
                    >
                      {dotColor ? (
                        <span className="inline-flex h-3.5 w-3.5 shrink-0 items-center justify-center">
                          <span
                            className="h-2.5 w-2.5 rounded-full"
                            style={{ backgroundColor: dotColor }}
                          />
                        </span>
                      ) : (
                        <Tag className="h-3.5 w-3.5 shrink-0 text-primary" />
                      )}
                      <span className="truncate">{col.name}</span>
                      {col.pinned && (
                        <Pin
                          className="h-2.5 w-2.5 shrink-0 text-primary/75"
                          aria-label={t("sidebar.pinnedCollection")}
                        />
                      )}
                    </button>
                    <div className="ml-2 flex shrink-0 items-center gap-0.5">
                      <span
                        className={cn(
                          "text-[12px] tabular-nums text-muted-foreground",
                          onBatchActivateCollection && "group-hover:hidden"
                        )}
                      >
                        {col.fontCount}
                      </span>
                      {onBatchActivateCollection && (
                        <button
                          type="button"
                          data-no-col-drag
                          onClick={(e) => {
                            e.stopPropagation();
                            onBatchActivateCollection(col.id, col.name, true);
                          }}
                          title={t("batchAct.activateCollection")}
                          className="hidden rounded p-0.5 text-muted-foreground hover:bg-emerald-500/15 hover:text-emerald-500 group-hover:inline-flex"
                        >
                          <Zap className="h-3 w-3" />
                        </button>
                      )}
                    </div>
                  </div>
                  </React.Fragment>
                );
              })}
            </div>
          )}
            </>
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
              <NotchedCircleIcon className="h-3.5 w-3.5 shrink-0" />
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

        {onOpenFontMigration && (
          <button
            type="button"
            onClick={onOpenFontMigration}
            className="flex w-full items-center justify-between gap-2 rounded-lg bg-background/45 px-2.5 py-1.5 text-left text-xs text-muted-foreground transition-colors hover:bg-card/85 hover:text-foreground"
          >
            <span className="flex items-center gap-2 whitespace-nowrap min-w-0">
              <HardDrive className="h-3.5 w-3.5 shrink-0" />
              <span className="truncate">{t("sidebar.fontMigration")}</span>
            </span>
          </button>
        )}

        {onOpenSettings && (
          <button
            type="button"
            onClick={onOpenSettings}
            title={t("title.settingsTooltip")}
            className="flex w-full items-center justify-between gap-2 rounded-lg bg-background/45 px-2.5 py-1.5 text-left text-xs text-muted-foreground transition-colors hover:bg-card/85 hover:text-foreground"
          >
            <span className="flex items-center gap-2 whitespace-nowrap min-w-0">
              <Settings className="h-3.5 w-3.5 shrink-0" />
              <span className="truncate">{t("title.settingsShort")}</span>
            </span>
          </button>
        )}

        {showCuratorWorkbench && onOpenCuratorWorkbench && (
          <button
            type="button"
            onClick={onOpenCuratorWorkbench}
            aria-current={curatorActive ? "page" : undefined}
            className={cn(
              "flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-left text-xs transition-colors",
              curatorActive
                ? "bg-primary/18 font-semibold text-primary ring-1 ring-primary/35"
                : "bg-primary/10 font-medium text-primary hover:bg-primary/18"
            )}
          >
            <span className="flex items-center gap-2 whitespace-nowrap min-w-0">
              <ShieldCheck className="h-3.5 w-3.5 shrink-0" />
              <span className="truncate">{t("sidebar.curator")}</span>
            </span>
          </button>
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

      {colCtx && (() => {
        const isPinned = Boolean(colCtx.col.pinned);
        const sameGroup = collections.filter((c) => Boolean(c.pinned) === isPinned);
        const idxInGroup = sameGroup.findIndex((c) => c.id === colCtx.col.id);
        const canMoveUp = Boolean(onReorderCollections) && idxInGroup > 0;
        const canMoveDown =
          Boolean(onReorderCollections) && idxInGroup >= 0 && idxInGroup < sameGroup.length - 1;
        return (
        <div
          ref={colCtxRef}
          style={{
            left: Math.min(colCtx.x, Math.max(8, (typeof window !== "undefined" ? window.innerWidth : 1200) - 232)),
            top: Math.min(colCtx.y, Math.max(8, (typeof window !== "undefined" ? window.innerHeight : 800) - 340)),
            width: 224,
          }}
          onContextMenu={(e) => e.preventDefault()}
          className="popover-enter fixed z-50 rounded-lg border border-border bg-popover p-1 text-popover-foreground shadow-popover-soft select-none"
        >
          <div className="mb-1 border-b border-border/70 px-2.5 py-1 text-[11px] font-medium text-muted-foreground truncate">
            {colCtx.col.name} ({colCtx.col.fontCount})
          </div>
          {onTogglePinCollection && (
            <button
              type="button"
              onClick={() => {
                onTogglePinCollection(colCtx.col.id, !isPinned);
                setColCtx(null);
              }}
              className="flex w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-xs text-foreground transition-colors hover:bg-accent"
            >
              {isPinned ? (
                <PinOff className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
              ) : (
                <Pin className="h-3.5 w-3.5 shrink-0 text-primary" />
              )}
              <span className="truncate">
                {isPinned ? t("sidebar.unpinCollection") : t("sidebar.pinCollection")}
              </span>
            </button>
          )}
          {onReorderCollections && sameGroup.length > 1 && (
            <div className="flex items-center gap-1 px-0.5 py-0.5">
              <button
                type="button"
                disabled={!canMoveUp}
                onClick={() => {
                  moveCollectionByDelta(colCtx.col, -1);
                  setColCtx(null);
                }}
                className="flex flex-1 items-center justify-center gap-1 rounded-md px-2 py-1 text-xs text-foreground transition-colors hover:bg-accent disabled:opacity-35 disabled:pointer-events-none"
              >
                <ArrowUp className="h-3 w-3 shrink-0 text-muted-foreground" />
                <span>{t("sidebar.moveCollectionUp")}</span>
              </button>
              <button
                type="button"
                disabled={!canMoveDown}
                onClick={() => {
                  moveCollectionByDelta(colCtx.col, 1);
                  setColCtx(null);
                }}
                className="flex flex-1 items-center justify-center gap-1 rounded-md px-2 py-1 text-xs text-foreground transition-colors hover:bg-accent disabled:opacity-35 disabled:pointer-events-none"
              >
                <ArrowDown className="h-3 w-3 shrink-0 text-muted-foreground" />
                <span>{t("sidebar.moveCollectionDown")}</span>
              </button>
            </div>
          )}
          {(onTogglePinCollection || (onReorderCollections && sameGroup.length > 1)) && (
            <div className="my-1 h-px bg-border" />
          )}
          {onBatchActivateCollection && (
            <>
              <button
                type="button"
                onClick={() => {
                  onBatchActivateCollection(colCtx.col.id, colCtx.col.name, true);
                  setColCtx(null);
                }}
                className="flex w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-xs text-foreground transition-colors hover:bg-accent"
              >
                <Zap className="h-3.5 w-3.5 shrink-0 text-emerald-500" />
                <span className="truncate">{t("batchAct.activateCollection")}</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  onBatchActivateCollection(colCtx.col.id, colCtx.col.name, false);
                  setColCtx(null);
                }}
                className="flex w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-xs text-foreground transition-colors hover:bg-accent"
              >
                <PowerOff className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
                <span className="truncate">{t("batchAct.deactivateCollection")}</span>
              </button>
              <div className="my-1 h-px bg-border" />
            </>
          )}
          {onExportCollection && (
            <button
              type="button"
              onClick={() => {
                onExportCollection(colCtx.col.id, colCtx.col.name);
                setColCtx(null);
              }}
              className="flex w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-xs text-foreground transition-colors hover:bg-accent"
            >
              <Package className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
              <span className="truncate">{t("sidebar.exportZip")}</span>
            </button>
          )}
          {onUpdateCollection && (
            <button
              type="button"
              onClick={() => {
                setCreatingCol(false);
                setEditingCol({
                  id: colCtx.col.id,
                  name: colCtx.col.name,
                  color: normalizeCollectionColor(colCtx.col.color),
                });
                setColCtx(null);
              }}
              className="flex w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-xs text-foreground transition-colors hover:bg-accent"
            >
              <Pencil className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
              <span className="truncate">{t("sidebar.editCollection")}</span>
            </button>
          )}
          <div className="my-1 h-px bg-border" />
          <button
            type="button"
            onClick={() => {
              onDeleteCollection(colCtx.col.id);
              setColCtx(null);
            }}
            className="flex w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-xs text-destructive transition-colors hover:bg-destructive/10"
          >
            <Trash2 className="h-3.5 w-3.5 shrink-0" />
            <span className="truncate">{t("sidebar.deleteCollection")}</span>
          </button>
        </div>
        );
      })()}
    </aside>
  );
};

const CollectionColorSwatches: React.FC<{
  value: string | null;
  onChange: (next: string | null) => void;
  defaultTitle: string;
}> = ({ value, onChange, defaultTitle }) => (
  <div className="flex flex-wrap items-center gap-1.5 px-0.5">
    <button
      type="button"
      title={defaultTitle}
      onClick={() => onChange(null)}
      className={cn(
        "flex h-3.5 w-3.5 items-center justify-center rounded-full border border-border bg-muted/70 transition-transform hover:scale-110",
        !value && "ring-2 ring-primary ring-offset-1 ring-offset-surface"
      )}
    >
      <span className="h-1.5 w-1.5 rounded-full bg-primary/70" />
    </button>
    {COLLECTION_COLOR_PRESETS.map((preset) => {
      const selected = value?.toLowerCase() === preset.hex.toLowerCase();
      return (
        <button
          key={preset.id}
          type="button"
          aria-label={preset.id}
          onClick={() => onChange(selected ? null : preset.hex)}
          style={{ backgroundColor: preset.hex }}
          className={cn(
            "h-3.5 w-3.5 rounded-full transition-transform hover:scale-110",
            selected && "ring-2 ring-foreground/80 ring-offset-1 ring-offset-surface"
          )}
        />
      );
    })}
  </div>
);
