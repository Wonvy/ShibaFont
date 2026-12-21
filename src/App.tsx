import React, {
  Suspense,
  lazy,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  AlertCircle,
  CheckCircle2,
  Folder,
  Loader2,
  MessageSquare,
  ScanSearch,
  Upload,
  Wand2,
} from "lucide-react";
import type {
  ApiServerInfo,
  AppSettings,
  BatchCurateRequest,
  CustomLocalePack,
  EdgeDockState,
  FontCollection,
  FontQuery,
  FontRecord,
  FontSortMode,
  FontStats,
  FontUsageRef,
  FontViewMode,
  LicenseTier,
  SidebarFilter,
  TargetAppInfo,
  TaskProgressEvent,
  ThemeMode,
  WatchedFolder,
} from "./types";
import {
  appendAppLog,
  applyFont,
  batchCurateFonts,
  batchSetFontsActivated,
  cancelBackgroundTask,
  createCollection,
  defaultSettingsFallback,
  deleteCollection,
  updateCollection,
  downloadCloudFont,
  exportCollectionZip,
  extractDocumentFontsFromFile,
  extractDocumentFontsFromPath,
  getApiServerInfo,
  getEdgeDockState,
  getFontStats,
  getSettings,
  getTargetApp,
  importDroppedPaths,
  importFontFileToBridge,
  importFontsToFolder,
  isPrivateCloudConfigured,
  isPublicCatalogConfigured,
  isTauriRuntime,
  isWindowsPlatform,
  listCollections,
  listWatchedFolders,
  listenEvent,
  pickAndAddFolder,
  publishPublicSlimIndex,
  queryFonts,
  readLocalImageDataUrl,
  refreshPublicCatalogCache,
  removeWatchedFolder,
  renameFontFile,
  reorderCollections,
  rescanAllFonts,
  rescanFolder,
  revealInExplorer,
  copyFontFilesToClipboard,
  saveTextFile,
  saveSettings,
  setCollectionPinned,
  setFolderOptions,
  setFontActivated,
  setFontFavorite,
  setFontsLicense,
  setFontTags,
  subscribeTauriDragDrop,
  syncCloudLibrary,
  syncFolderToCloud,
  syncFontsToCloud,
  unsyncFontsFromCloud,
  toggleFontCollection,
  openSearchWindow,
  windowControls,
} from "./lib/tauri";
import {
  computeFilterFacets,
  DEFAULT_AUTO_FILTERS,
  getNormalizedFamilyKey,
  hasActiveAutoFilters,
  isCustomStyle,
  matchesAutoFilters,
  type AutoFilterState,
  type FontShapeFilter,
  type ScriptCategory,
} from "./lib/fontClassifier";
import { folderDropTargetAt, type FolderDropTarget } from "./lib/fontDrag";
import type { BrowserFolderBundle } from "./lib/browserFonts";
import { I18nProvider, useI18n } from "./lib/i18n";
import { invalidateFontFaceFailure } from "./lib/fontLoader";
import { formatBytes } from "./lib/utils";
import { applyAccentColor, applySelectChevronAccent } from "./lib/theme";
import {
  checkForUpdates,
  getCurrentAppVersion,
  installPendingUpdate,
  openExternalUrl,
  type UpdateCheckResult,
  type UpdateDownloadProgress,
} from "./lib/updater";
import { TitleBar } from "./components/TitleBar";
import { TaskProgressBar } from "./components/TaskProgressBar";
import { hydrateCustomStyles } from "./lib/customStyles";
import { expiryState } from "./lib/licenseEvidence";
import { blockReasonKey, isPublicDownloadBlocked } from "./lib/licenseReference";
import { Sidebar } from "./components/Sidebar";
import { FontToolbar, TARGET_APP_LABELS } from "./components/FontToolbar";
import { FontFilterBar } from "./components/FontFilterBar";
import { FontList } from "./components/FontList";
import { FontDragGhost } from "./components/FontDragGhost";
import { FontDetailDrawer, type InspectorTab } from "./components/FontDetailDrawer";
import { FontLoupeOverlay, type LoupePointer } from "./components/FontLoupeOverlay";
import { FontQuickPreviewModal } from "./components/FontQuickPreviewModal";
import { SearchOverviewPopover } from "./components/SearchOverviewPopover";
import { FontContextMenu } from "./components/FontContextMenu";
const FontResolveDialog = lazy(() =>
  import("./components/FontResolveDialog").then((m) => ({ default: m.FontResolveDialog }))
);
const FontCompareDialog = lazy(() =>
  import("./components/FontCompareDialog").then((m) => ({ default: m.FontCompareDialog }))
);
const FontImageMatchDialog = lazy(() =>
  import("./components/FontImageMatchDialog").then((m) => ({ default: m.FontImageMatchDialog }))
);
const LibraryAuditDialog = lazy(() =>
  import("./components/LibraryAuditDialog").then((m) => ({ default: m.LibraryAuditDialog }))
);
const FontMigrationDialog = lazy(() =>
  import("./components/FontMigrationDialog").then((m) => ({ default: m.FontMigrationDialog }))
);
import type { SettingsTab } from "./components/SettingsDialog";
const SettingsDialog = lazy(() =>
  import("./components/SettingsDialog").then((m) => ({ default: m.SettingsDialog }))
);
const ApiDocsDialog = lazy(() =>
  import("./components/ApiDocsDialog").then((m) => ({ default: m.ApiDocsDialog }))
);
import { FolderPickerDialog } from "./components/FolderPickerDialog";
import { FolderContextMenu } from "./components/FolderContextMenu";
import { FolderCurateDialog } from "./components/FolderCurateDialog";
import { FolderRemarkDialog } from "./components/FolderRemarkDialog";
const CuratorWorkbenchDialog = lazy(() =>
  import("./components/CuratorWorkbenchDialog").then((m) => ({
    default: m.CuratorWorkbenchDialog,
  }))
);
import { FontRenameDialog } from "./components/FontRenameDialog";
const CloudSyncConfirmDialog = lazy(() =>
  import("./components/CloudSyncConfirmDialog").then((m) => ({
    default: m.CloudSyncConfirmDialog,
  }))
);
const AiCopyrightDialog = lazy(() =>
  import("./components/AiCopyrightDialog").then((m) => ({ default: m.AiCopyrightDialog }))
);

/** Stays true once `open` has been true, so lazily loaded dialogs mount on first use and keep their close animation. */
function useOpenedOnce(open: boolean): boolean {
  const [opened, setOpened] = useState(open);
  useEffect(() => {
    if (open) setOpened(true);
  }, [open]);
  return opened || open;
}
const UpdateDialog = lazy(() =>
  import("./components/UpdateDialog").then((m) => ({ default: m.UpdateDialog }))
);
import { FeedbackDialog } from "./components/FeedbackDialog";
import type { AiFontLicenseResult } from "./lib/ai";
import {
  buildFontSearchQuery,
  buildSearchUrl,
  resolveSearchEngine,
  type FontSearchKind,
} from "./lib/webSearch";
import {
  dismissSearchOverviewNow,
  scheduleSearchOverview,
} from "./lib/searchOverview";

interface UrlPreviewOverrides {
  lang?: string;
  theme?: ThemeMode;
  view?: FontViewMode;
  detail?: boolean;
  inspectorTab?: InspectorTab;
  collapsed?: boolean;
  settings?: SettingsTab;
  folderPicker?: boolean;
}

function readUrlOverrides(): UrlPreviewOverrides {
  if (typeof window === "undefined") return {};
  const sp = new URLSearchParams(window.location.search);
  const lang = sp.get("lang") || undefined;
  const rawTheme = sp.get("theme");
  const theme: ThemeMode | undefined =
    rawTheme === "dark" || rawTheme === "light" || rawTheme === "paper"
      ? rawTheme
      : undefined;
  const rawView = sp.get("view");
  const view: FontViewMode | undefined =
    rawView === "list" || rawView === "grid" || rawView === "paged" || rawView === "glyph"
      ? rawView
      : undefined;
  const detail = sp.get("detail") === "1";
  const rawInspector = sp.get("inspectorTab");
  const inspectorTab: InspectorTab | undefined =
    rawInspector === "overview" || rawInspector === "glyphs" || rawInspector === "internals"
      ? rawInspector
      : undefined;
  const collapsed = sp.get("collapsed") === "1";
  const rawSettings = sp.get("settings");
  const settings: SettingsTab | undefined =
    rawSettings === "appearance" ||
    rawSettings === "folders" ||
    rawSettings === "bridge" ||
    rawSettings === "cloud" ||
    rawSettings === "ai" ||
    rawSettings === "api" ||
    rawSettings === "updates"
      ? rawSettings
      : undefined;
  const folderPicker = sp.get("folderPicker") === "1";
  return { lang, theme, view, detail, inspectorTab, collapsed, settings, folderPicker };
}

/** Every font in the library, whatever the sidebar shows. */
const CURATOR_FONT_QUERY: FontQuery = { limit: 1_000_000 };

const LEFT_DEFAULT = 240;
const LEFT_MIN = 160;
const LEFT_MAX = 420;
const RIGHT_DEFAULT = 360;
const RIGHT_MIN = 280;
const RIGHT_MAX = 600;
const CENTER_MIN = 340;
const LEFT_WIDTH_KEY = "shibafont_left_width_v2";
const LEFT_COLLAPSED_KEY = "shibafont_left_collapsed";
const RIGHT_WIDTH_KEY = "shibafont_right_width";

function readStoredWidth(
  key: string,
  fallback: number,
  min: number,
  max: number
): number {
  if (typeof window === "undefined") return fallback;
  const raw = Number(window.localStorage.getItem(key));
  if (!Number.isFinite(raw) || raw <= 0) return fallback;
  return Math.max(min, Math.min(max, Math.round(raw)));
}

function readOptionalStoredWidth(
  key: string,
  min: number,
  max: number
): number | null {
  if (typeof window === "undefined") return null;
  const raw = Number(window.localStorage.getItem(key));
  if (!Number.isFinite(raw) || raw <= 0) return null;
  return Math.max(min, Math.min(max, Math.round(raw)));
}

const FONT_EXT_RE = /\.(ttf|otf|ttc|woff2)$/i;
const IMAGE_EXT_RE = /\.(png|jpe?g|webp|bmp|gif)$/i;
const DOC_EXT_RE =
  /\.(pptx|potx|ppsx|docx|dotx|svg|html|htm|css|psd|psb|idml|indd|ai|pdf|eps|sketch|xd|cdr|fig)$/i;

function normalizeMatchFontKey(raw?: string | null): string {
  return (raw || "").trim().toLowerCase().replace(/[\s_-]+/g, "");
}

function mergeUniqueFontNames(lists: string[][]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const list of lists) {
    for (const raw of list) {
      const clean = raw.trim();
      if (!clean) continue;
      const lower = clean.toLowerCase();
      if (seen.has(lower)) continue;
      seen.add(lower);
      out.push(clean);
    }
  }
  return out;
}

async function collectDroppedFontFiles(dt: DataTransfer): Promise<File[]> {
  const out: File[] = [];
  const items = Array.from(dt.items || []);

  const walkEntry = async (entry: FileSystemEntry): Promise<void> => {
    if (entry.isFile) {
      const file = await new Promise<File>((resolve, reject) =>
        (entry as FileSystemFileEntry).file(resolve, reject)
      );
      if (FONT_EXT_RE.test(file.name)) out.push(file);
    } else if (entry.isDirectory) {
      const reader = (entry as FileSystemDirectoryEntry).createReader();
      const readBatch = (): Promise<FileSystemEntry[]> =>
        new Promise((resolve, reject) => reader.readEntries(resolve, reject));
      let batch = await readBatch();
      while (batch.length > 0) {
        for (const child of batch) {
          await walkEntry(child);
        }
        batch = await readBatch();
      }
    }
  };

  if (items.length > 0 && typeof items[0].webkitGetAsEntry === "function") {
    for (const item of items) {
      const entry = item.webkitGetAsEntry();
      if (entry) await walkEntry(entry);
    }
  }
  if (out.length === 0 && dt.files.length > 0) {
    for (const f of Array.from(dt.files)) {
      if (FONT_EXT_RE.test(f.name)) out.push(f);
    }
  }
  return out;
}

const EMPTY_CUSTOM_LOCALES: CustomLocalePack[] = [];

export const App: React.FC = () => {
  const urlOverrides = useMemo(() => readUrlOverrides(), []);
  const [settings, setSettings] = useState<AppSettings>(() => ({
    ...defaultSettingsFallback,
    ...(urlOverrides.lang ? { locale: urlOverrides.lang } : {}),
    ...(urlOverrides.theme ? { theme: urlOverrides.theme } : {}),
    ...(urlOverrides.view ? { viewMode: urlOverrides.view } : {}),
  }));

  const persistSettings = useCallback(async (next: AppSettings) => {
    setSettings(next);
    await saveSettings(next);
  }, []);

  return (
    <I18nProvider
      locale={settings.locale || "zh-CN"}
      customLocales={
        settings.customLocales?.length ? settings.customLocales : EMPTY_CUSTOM_LOCALES
      }
      onChangeLocale={(code) => {
        persistSettings({ ...settings, locale: code });
      }}
      onChangeCustomLocales={(packs: CustomLocalePack[], switchToCode?: string) => {
        persistSettings({
          ...settings,
          customLocales: packs,
          locale: switchToCode || settings.locale,
        });
      }}
    >
      <WorkspaceShell
        settings={settings}
        setSettings={setSettings}
        persistSettings={persistSettings}
        urlOverrides={urlOverrides}
      />
    </I18nProvider>
  );
};

interface WorkspaceShellProps {
  settings: AppSettings;
  setSettings: React.Dispatch<React.SetStateAction<AppSettings>>;
  persistSettings: (next: AppSettings) => Promise<void>;
  urlOverrides: UrlPreviewOverrides;
}

const VIEW_FILTERS_KEY = "shibafont_view_filters";
const EXPIRY_REMINDER_KEY = "shibafont_expiry_reminded_on";
/** Must match the range of the size slider in the View menu. */
const PREVIEW_SIZE_MIN = 18;
const PREVIEW_SIZE_MAX = 128;
const PREVIEW_SIZE_STEP = 2;
const PREVIEW_SIZE_DEFAULT = 30;
const clampPreviewSize = (n: number) =>
  Math.max(PREVIEW_SIZE_MIN, Math.min(PREVIEW_SIZE_MAX, Math.round(n)));

const WorkspaceShell: React.FC<WorkspaceShellProps> = ({
  settings,
  setSettings,
  persistSettings,
  urlOverrides,
}) => {
  const { t, locale } = useI18n();

  const [fonts, setFonts] = useState<FontRecord[]>([]);
  const [stats, setStats] = useState<FontStats>({
    total: 0,
    systemCount: 0,
    folderCount: 0,
    cloudOnlyCount: 0,
    activatedCount: 0,
    favoriteCount: 0,
    syncedCount: 0,
    recentCount: 0,
    freeCommercialCount: 0,
  });
  const [folders, setFolders] = useState<WatchedFolder[]>([]);
  const [collections, setCollections] = useState<FontCollection[]>([]);
  const [filter, setFilter] = useState<SidebarFilter>({ kind: "all" });
  const filterRef = useRef<SidebarFilter>(filter);
  filterRef.current = filter;
  const foldersRef = useRef<WatchedFolder[]>(folders);
  foldersRef.current = folders;
  const [searchQuery, setSearchQuery] = useState("");
  const [sortMode, setSortMode] = useState<FontSortMode>("name");
  const [targetApp, setTargetApp] = useState<TargetAppInfo>({
    appKind: "unknown",
    processName: "",
    windowTitle: "",
    displayLabel: "",
    detectedAt: 0,
  });
  const [apiInfo, setApiInfo] = useState<ApiServerInfo | null>(null);

  const [selectedFontId, setSelectedFontId] = useState<string | null>(null);
  const [detailFontId, setDetailFontId] = useState<string | null>(null);
  const [rightPanelOpen, setRightPanelOpen] = useState(
    Boolean(urlOverrides.detail) && !urlOverrides.collapsed
  );
  const rightPanelOpenRef = useRef(rightPanelOpen);
  rightPanelOpenRef.current = rightPanelOpen;
  const rightPanelResizeMetaRef = useRef<{
    appliedDelta: number;
    shiftedX: number;
    wasClamped: boolean;
  } | null>(null);
  const [inspectorTab, setInspectorTab] = useState<InspectorTab>(
    urlOverrides.inspectorTab || "overview"
  );
  const [autoFilters, setAutoFilters] = useState<AutoFilterState>(DEFAULT_AUTO_FILTERS);
  // Remember the filter bar per sidebar view (e.g. 云端字库 keeps 「可商用」 across restarts).
  const viewFilterKey =
    filter.kind === "folder"
      ? filter.subfolderPath
        ? `folder:${filter.folderId}:${filter.subfolderPath}`
        : `folder:${filter.folderId}`
      : filter.kind === "collection"
        ? `collection:${filter.collectionId}`
        : filter.kind;
  const loadedViewKeyRef = useRef<string | null>(null);
  useEffect(() => {
    loadedViewKeyRef.current = viewFilterKey;
    let raw: Record<string, unknown> | undefined;
    try {
      raw = JSON.parse(window.localStorage.getItem(VIEW_FILTERS_KEY) || "{}")[viewFilterKey];
    } catch {
      raw = undefined;
    }
    const migrated: Partial<AutoFilterState> = {};
    if (raw && typeof raw === "object") {
      if (typeof raw.script === "string") {
        if (raw.script === "cjk") migrated.script = "zh_hans";
        else if (raw.script === "latin") migrated.script = "en";
        else if (
          ["all", "zh_hans", "zh_hant", "ja", "ko", "en", "symbol"].includes(raw.script)
        ) {
          migrated.script = raw.script as ScriptCategory;
        }
      }
      if (typeof raw.style === "string") {
        if (raw.style === "all" || raw.style === "none" || isCustomStyle(raw.style)) {
          migrated.style = raw.style;
        }
      }
      if (
        typeof raw.shape === "string" &&
        ["all", "light", "regular", "medium", "bold", "italic", "variable"].includes(raw.shape)
      ) {
        migrated.shape = raw.shape as FontShapeFilter;
      } else if (raw.variableOnly === true) {
        migrated.shape = "variable";
      } else if (
        typeof raw.weight === "string" &&
        ["light", "regular", "medium", "bold"].includes(raw.weight)
      ) {
        migrated.shape = raw.weight as FontShapeFilter;
      }
      if (typeof raw.brand === "string") {
        migrated.brand = raw.brand as AutoFilterState["brand"];
      }
      if (typeof raw.license === "string") {
        migrated.license = raw.license as AutoFilterState["license"];
      }
      if (
        typeof raw.systemOs === "string" &&
        [
          "all",
          "any_default",
          "os_commercial",
          "windows",
          "macos",
          "both_os",
          "non_default",
        ].includes(raw.systemOs)
      ) {
        migrated.systemOs = raw.systemOs as AutoFilterState["systemOs"];
      }
      if (typeof raw.cloud === "string") {
        migrated.cloud = raw.cloud as AutoFilterState["cloud"];
      }
    }
    setAutoFilters({
      ...DEFAULT_AUTO_FILTERS,
      ...migrated,
      format: DEFAULT_AUTO_FILTERS.format,
    });
  }, [viewFilterKey]);
  useEffect(() => {
    const key = loadedViewKeyRef.current;
    if (!key) return;
    try {
      const all = JSON.parse(window.localStorage.getItem(VIEW_FILTERS_KEY) || "{}");
      if (hasActiveAutoFilters(autoFilters)) all[key] = autoFilters;
      else delete all[key];
      window.localStorage.setItem(VIEW_FILTERS_KEY, JSON.stringify(all));
    } catch {
      /* storage unavailable */
    }
  }, [autoFilters]);
  const [filterDropdownOpen, setFilterDropdownOpen] = useState(false);
  /** Font list scrolling down hides the toolbar; scrolling up shows it again. */
  const [toolbarHidden, setToolbarHidden] = useState(false);
  const [feedbackOpen, setFeedbackOpen] = useState(false);
  const [familyExpandCmd, setFamilyExpandCmd] = useState<{ expand: boolean; seq: number } | null>(null);
  const [magnifierMode, setMagnifierMode] = useState(false);
  /** Holding Alt shows the magnifier temporarily, without toggling magnifierMode. */
  const [altLoupe, setAltLoupe] = useState(false);
  const loupeActive = magnifierMode || altLoupe;
  const [magnifierZoom] = useState(4);
  const [groupByFamily, setGroupByFamily] = useState<boolean>(() => {
    if (typeof window === "undefined") return true;
    const saved = window.localStorage.getItem("shibafont_group_by_family");
    return saved === null ? true : saved === "1";
  });
  const [fontResolveOpen, setFontResolveOpen] = useState(false);
  const [resolveInitialNames, setResolveInitialNames] = useState<string[]>([]);
  const [resolveDocName, setResolveDocName] = useState<string | null>(null);
  const [resolveDocPath, setResolveDocPath] = useState<string | null>(null);
  const [resolveInitialDocs, setResolveInitialDocs] = useState<
    Array<{
      fileName: string;
      path?: string | null;
      fontNames: string[];
      fontUsages?: Record<string, FontUsageRef[]>;
      fontUsageCounts?: Record<string, number>;
    }>
  >([]);
  const [compareIds, setCompareIds] = useState<string[]>([]);
  const [compareOpen, setCompareOpen] = useState(false);
  const [imageMatchOpen, setImageMatchOpen] = useState(false);
  const [pendingMatchImageSrc, setPendingMatchImageSrc] = useState<string | null>(null);
  const [auditOpen, setAuditOpen] = useState(false);
  const [migrationOpen, setMigrationOpen] = useState(false);
  const [curatorOpen, setCuratorOpen] = useState(false);
  /** The curator works on the whole library, not the sidebar's current view. */
  const [curatorFonts, setCuratorFonts] = useState<FontRecord[]>([]);
  const curatorOpenRef = useRef(false);
  const lastCuratorFolderScopeRef = useRef<string | null>(null);
  const [curateFolder, setCurateFolder] = useState<WatchedFolder | null>(null);
  const [taskProgress, setTaskProgress] = useState<TaskProgressEvent | null>(null);
  const [cancellingTask, setCancellingTask] = useState(false);
  const [publishingSlim, setPublishingSlim] = useState(false);
  const [publishSlimResult, setPublishSlimResult] = useState<string | null>(null);
  const [edgeDockState, setEdgeDockState] = useState<EdgeDockState>({
    enabled: true,
    previewEdge: null,
    dockedEdge: null,
    collapsed: false,
  });
  const fontCacheRef = useRef<Map<string, FontRecord>>(new Map());
  const progressClearTimerRef = useRef<number | null>(null);
  const [hoveredFont, setHoveredFont] = useState<FontRecord | null>(null);
  const [quickPreviewFontId, setQuickPreviewFontId] = useState<string | null>(null);
  const [hoverPreviewFont, setHoverPreviewFont] = useState<FontRecord | null>(null);
  const hoverPreviewTimerRef = useRef<number | null>(null);
  const [loupePointer, setLoupePointer] = useState<LoupePointer | null>(null);
  const [ctxMenu, setCtxMenu] = useState<{ font: FontRecord; x: number; y: number } | null>(
    null
  );
  const [dragHovering, setDragHovering] = useState(false);
  const [dragHoverKind, setDragHoverKind] = useState<"doc" | "image" | "font" | "folder" | "mixed">("mixed");
  const [dragHoverDocName, setDragHoverDocName] = useState<string | null>(null);
  const [externalDropTarget, setExternalDropTarget] = useState<FolderDropTarget | null>(null);
  const [miniMode, setMiniMode] = useState(false);
  const miniModeRef = useRef(miniMode);
  miniModeRef.current = miniMode;
  const [leftWidth, setLeftWidth] = useState<number | null>(() =>
    readOptionalStoredWidth(LEFT_WIDTH_KEY, LEFT_MIN, LEFT_MAX)
  );
  const [leftCollapsed, setLeftCollapsed] = useState<boolean>(() => {
    if (typeof window === "undefined") return false;
    try {
      return window.localStorage.getItem(LEFT_COLLAPSED_KEY) === "1";
    } catch {
      return false;
    }
  });
  const [rightWidth, setRightWidth] = useState<number>(() =>
    readStoredWidth(RIGHT_WIDTH_KEY, RIGHT_DEFAULT, RIGHT_MIN, RIGHT_MAX)
  );
  const [resizingSide, setResizingSide] = useState<"left" | "right" | null>(null);
  const leftWidthRef = useRef<number | null>(leftWidth);
  const leftCollapsedRef = useRef<boolean>(leftCollapsed);
  const rightWidthRef = useRef(rightWidth);
  leftWidthRef.current = leftWidth;
  leftCollapsedRef.current = leftCollapsed;
  rightWidthRef.current = rightWidth;

  const handleToggleLeftCollapsed = useCallback(() => {
    setLeftCollapsed((prev) => {
      const next = !prev;
      leftCollapsedRef.current = next;
      try {
        window.localStorage.setItem(LEFT_COLLAPSED_KEY, next ? "1" : "0");
      } catch {
        /* ignore */
      }
      return next;
    });
  }, []);
  const sidebarRef = useRef<HTMLElement>(null);
  const [sidebarMeasuredWidth, setSidebarMeasuredWidth] = useState<number>(() =>
    leftCollapsed ? 52 : (leftWidth ?? 160)
  );
  useEffect(() => {
    if (miniMode) return;
    const el = sidebarRef.current;
    if (!el) return;
    const sync = () => {
      const w = Math.round(el.getBoundingClientRect().width);
      if (w > 0) setSidebarMeasuredWidth(w);
    };
    sync();
    if (typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(sync);
    ro.observe(el);
    return () => ro.disconnect();
  }, [miniMode, leftCollapsed, leftWidth]);
  const workspaceRowRef = useRef<HTMLDivElement>(null);
  const restoreBoundsRef = useRef<{
    width: number;
    height: number;
    x: number;
    y: number;
  } | null>(null);
  const [isMaximized, setIsMaximized] = useState(false);

  const [scanning, setScanning] = useState(false);
  const [syncing, setSyncing] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(Boolean(urlOverrides.settings));
  const [settingsTab, setSettingsTab] = useState<SettingsTab>(
    urlOverrides.settings || "appearance"
  );
  const [apiDocsOpen, setApiDocsOpen] = useState(false);
  const [folderPickerOpen, setFolderPickerOpen] = useState(
    Boolean(urlOverrides.folderPicker)
  );
  const [renameFont, setRenameFont] = useState<FontRecord | null>(null);
  const [hoveredFolder, setHoveredFolder] = useState<WatchedFolder | null>(null);
  const [folderCtxMenu, setFolderCtxMenu] = useState<{
    folder: WatchedFolder;
    subfolder?: { path: string; name: string };
    x: number;
    y: number;
  } | null>(null);
  const [excludeSubfolderCountIds, setExcludeSubfolderCountIds] = useState<Set<string>>(() => {
    try {
      const raw = JSON.parse(
        window.localStorage.getItem("shibafont_folder_exclude_sub_count") || "[]"
      );
      return Array.isArray(raw) ? new Set(raw.filter((x): x is string => typeof x === "string")) : new Set();
    } catch {
      return new Set();
    }
  });
  const toggleFolderIncludeSubCount = useCallback((folderId: string) => {
    setExcludeSubfolderCountIds((prev) => {
      const next = new Set(prev);
      if (next.has(folderId)) next.delete(folderId);
      else next.add(folderId);
      try {
        window.localStorage.setItem(
          "shibafont_folder_exclude_sub_count",
          JSON.stringify(Array.from(next))
        );
      } catch {
        /* ignore */
      }
      return next;
    });
  }, []);
  const [remarkFolder, setRemarkFolder] = useState<WatchedFolder | null>(null);
  const [syncConfirmOpen, setSyncConfirmOpen] = useState(false);
  const [syncConfirmIncludeSystem, setSyncConfirmIncludeSystem] = useState(false);
  const [selectedFontIds, setSelectedFontIds] = useState<string[]>([]);
  const [aiDialogOpen, setAiDialogOpen] = useState(false);
  const compareMounted = useOpenedOnce(compareOpen);
  const imageMatchMounted = useOpenedOnce(imageMatchOpen);
  const auditMounted = useOpenedOnce(auditOpen);
  const migrationMounted = useOpenedOnce(migrationOpen);
  const curatorMounted = useOpenedOnce(curatorOpen);
  const apiDocsMounted = useOpenedOnce(apiDocsOpen);
  const aiDialogMounted = useOpenedOnce(aiDialogOpen);
  const settingsMounted = useOpenedOnce(settingsOpen);
  const fontResolveMounted = useOpenedOnce(fontResolveOpen);
  const syncConfirmMounted = useOpenedOnce(syncConfirmOpen);
  const [aiTargetFonts, setAiTargetFonts] = useState<FontRecord[]>([]);
  const [browserFolders, setBrowserFolders] = useState<WatchedFolder[]>([]);
  const [browserFonts, setBrowserFonts] = useState<FontRecord[]>([]);
  const [statusNotice, setStatusNotice] = useState<string | null>(null);
  const [statusAction, setStatusAction] = useState<{ label: string; run: () => void } | null>(
    null
  );
  const [applyStatus, setApplyStatus] = useState<{
    seq: number;
    fontId: string;
    fontName: string;
    stage: "downloading" | "activating" | "applying" | "done" | "error";
    targetApp?: string;
    detail?: string;
  } | null>(null);
  const applySeqRef = useRef(0);
  const applyInFlightKeyRef = useRef<string | null>(null);
  const applyClearTimerRef = useRef<number | null>(null);

  // Auto-updater state
  const [appVersion, setAppVersion] = useState("0.2.1");
  const [checkingUpdate, setCheckingUpdate] = useState(false);
  const [updateInfo, setUpdateInfo] = useState<UpdateCheckResult | null>(null);
  const [updateDialogOpen, setUpdateDialogOpen] = useState(false);
  const updateDialogMounted = useOpenedOnce(updateDialogOpen);
  const [updateInstalling, setUpdateInstalling] = useState(false);
  const [updateProgress, setUpdateProgress] = useState<UpdateDownloadProgress | null>(
    null
  );
  const [updateError, setUpdateError] = useState<string | null>(null);

  const searchInputRef = useRef<HTMLInputElement>(null);
  const autoCheckedRef = useRef(false);

  const showNotice = useCallback(
    (msg: string, action: { label: string; run: () => void } | null, durationMs: number) => {
      setStatusNotice(msg);
      setStatusAction(action);
      window.setTimeout(() => {
        setStatusNotice((prev) => {
          if (prev !== msg) return prev;
          setStatusAction(null);
          return null;
        });
      }, durationMs);
    },
    []
  );
  const notify = useCallback((msg: string) => showNotice(msg, null, 3200), [showNotice]);
  /** Notice with a clickable action (e.g. "Show in folder"); stays up a little longer. */
  const notifyWithAction = useCallback(
    (msg: string, action: { label: string; run: () => void }) => showNotice(msg, action, 8000),
    [showNotice]
  );

  // Apply theme, grain, and accent tokens to <html>
  useEffect(() => {
    const root = document.documentElement;
    root.setAttribute("data-theme", settings.theme || "dark");
    root.setAttribute("data-grain", settings.grain ? "on" : "off");
    applyAccentColor(settings.accentColor);
    applySelectChevronAccent();
  }, [settings.theme, settings.grain, settings.accentColor]);

  const buildFontQuery = useCallback((): FontQuery => {
    const q: FontQuery = {
      q: searchQuery.trim() || undefined,
      sort: sortMode,
      limit: 5000,
    };
    if (filter.kind === "system") q.source = "system";
    else if (filter.kind === "recent") q.source = "recent";
    else if (filter.kind === "activated") q.activatedOnly = true;
    else if (filter.kind === "favorite") q.favoriteOnly = true;
    else if (filter.kind === "cloud") q.source = "cloud";
    else if (filter.kind === "folder") {
      q.folderId = filter.folderId;
      if (filter.subfolderPath) {
        q.folderPathPrefix = filter.subfolderPath;
      }
    }
    else if (filter.kind === "collection") q.collectionId = filter.collectionId;
    return q;
  }, [filter, searchQuery, sortMode]);

  const refreshLibrary = useCallback(async () => {
    try {
      const [list, st, fld, cols, all] = await Promise.all([
        queryFonts(buildFontQuery()),
        getFontStats(),
        listWatchedFolders(),
        listCollections(),
        curatorOpenRef.current ? queryFonts(CURATOR_FONT_QUERY) : null,
      ]);
      setFonts(list);
      setStats(st);
      setFolders(fld);
      setCollections(cols);
      if (all) setCuratorFonts(all);
    } catch (err) {
      notify(String(err));
    }
  }, [buildFontQuery, notify]);

  useEffect(() => {
    curatorOpenRef.current = curatorOpen;
    if (!curatorOpen) return;
    let cancelled = false;
    queryFonts(CURATOR_FONT_QUERY)
      .then((all) => {
        if (!cancelled) setCuratorFonts(all);
      })
      .catch((err) => notify(String(err)));
    return () => {
      cancelled = true;
    };
  }, [curatorOpen, notify]);

  const runUpdateCheck = useCallback(
    async (silent: boolean, skippedVersion?: string | null) => {
      setCheckingUpdate(true);
      setUpdateError(null);
      try {
        const res = await checkForUpdates();
        setUpdateInfo(res);
        if (res.hasUpdate) {
          void appendAppLog(
            "INFO",
            "updater",
            `Update available: ${res.currentVersion} -> ${res.latestVersion}`
          );
          const isSkipped =
            silent && skippedVersion && skippedVersion === res.latestVersion;
          if (!isSkipped) {
            setUpdateDialogOpen(true);
          }
        } else {
          void appendAppLog("INFO", "updater", `Up to date (v${res.currentVersion})`);
          if (!silent) {
            notify(t("update.upToDate", { ver: res.currentVersion }));
          }
        }
      } catch (err) {
        void appendAppLog("ERROR", "updater", `Update check failed: ${String(err)}`);
        if (!silent) {
          notify(t("update.failed", { err: String(err) }));
        }
      } finally {
        setCheckingUpdate(false);
      }
    },
    [notify, t]
  );

  const didInitRef = useRef(false);
  const lastPublicRefreshAtRef = useRef<number>(0);
  const settingsRef = useRef<AppSettings>(settings);
  settingsRef.current = settings;
  const [settingsReady, setSettingsReady] = useState(false);
  // Custom style categories live in settings; keep the shared store in sync.
  useEffect(() => {
    if (!settingsReady) return;
    hydrateCustomStyles(settings.customStyles, settings.registryCustomStyles, (list) => {
      void persistSettings({ ...settingsRef.current, customStyles: list });
    });
  }, [settingsReady, settings.customStyles, settings.registryCustomStyles, persistSettings]);
  const callbacksRef = useRef({
    refreshLibrary,
    notify,
    t,
    runUpdateCheck,
  });
  callbacksRef.current = {
    refreshLibrary,
    notify,
    t,
    runUpdateCheck,
  };

  const silentRefreshPublicCatalog = useCallback(
    async (cfg: AppSettings, minCooldownMs: number) => {
      if (
        !cfg.publicCatalog?.enabled ||
        !cfg.publicCatalog.baseUrl.trim() ||
        urlOverrides.lang ||
        urlOverrides.theme ||
        urlOverrides.settings ||
        urlOverrides.folderPicker
      ) {
        return;
      }
      const now = Date.now();
      if (now - lastPublicRefreshAtRef.current < minCooldownMs) {
        return;
      }
      lastPublicRefreshAtRef.current = now;
      try {
        await refreshPublicCatalogCache(cfg);
        await callbacksRef.current.refreshLibrary();
        const fresh = await getSettings().catch(() => null);
        if (fresh) {
          setSettings((prev) => ({ ...prev, registryCustomStyles: fresh.registryCustomStyles || [] }));
        }
      } catch {
        // Ignore silent background refresh errors
      }
    },
    [urlOverrides]
  );

  // Effect 1: One-time startup load
  useEffect(() => {
    if (didInitRef.current) return;
    didInitRef.current = true;
    (async () => {
      const [cfg, tgt, api, ver] = await Promise.all([
        getSettings(),
        getTargetApp(),
        getApiServerInfo(),
        getCurrentAppVersion(),
      ]);
      const merged: AppSettings = {
        ...defaultSettingsFallback,
        ...cfg,
        r2: {
          ...defaultSettingsFallback.r2,
          ...(cfg.r2 || {}),
        },
        publicCatalog: {
          ...defaultSettingsFallback.publicCatalog,
          ...(cfg.publicCatalog || {}),
        },
        ai: {
          ...defaultSettingsFallback.ai,
          ...(cfg.ai || {}),
          profiles: {
            ...(defaultSettingsFallback.ai?.profiles || {}),
            ...(cfg.ai?.profiles || {}),
          },
        },
        ...(urlOverrides.lang ? { locale: urlOverrides.lang } : {}),
        ...(urlOverrides.theme ? { theme: urlOverrides.theme } : {}),
        ...(urlOverrides.view ? { viewMode: urlOverrides.view } : {}),
      };
      setSettings(merged);
      setSettingsReady(true);
      setTargetApp(tgt);
      setApiInfo(api);
      setAppVersion(ver);

      void silentRefreshPublicCatalog(merged, 0);

      if (
        !autoCheckedRef.current &&
        merged.autoCheckUpdates &&
        !urlOverrides.lang &&
        !urlOverrides.theme &&
        !urlOverrides.settings &&
        !urlOverrides.folderPicker
      ) {
        autoCheckedRef.current = true;
        window.setTimeout(() => {
          callbacksRef.current.runUpdateCheck(true, merged.skippedUpdateVersion);
        }, 2500);
      }
    })();
    getEdgeDockState().then(setEdgeDockState).catch(() => {});
  }, [setSettings, silentRefreshPublicCatalog, urlOverrides]);

  // Periodic + focus background refresh for shared cloud font counts
  useEffect(() => {
    const onFocus = () => {
      void silentRefreshPublicCatalog(settingsRef.current, 45_000);
    };
    window.addEventListener("focus", onFocus);
    const timer = window.setInterval(() => {
      if (document.visibilityState === "visible") {
        void silentRefreshPublicCatalog(settingsRef.current, 150_000);
      }
    }, 180_000);
    return () => {
      window.removeEventListener("focus", onFocus);
      window.clearInterval(timer);
    };
  }, [silentRefreshPublicCatalog]);

  // Effect 2: Persistent event listeners (subscribed once)
  useEffect(() => {
    const unlisteners: Array<() => void> = [];
    listenEvent<TargetAppInfo>("target-app-changed", (info) => {
      setTargetApp(info);
    }).then((u) => unlisteners.push(u));

    listenEvent("library-updated", () => {
      callbacksRef.current.refreshLibrary();
    }).then((u) => unlisteners.push(u));

    listenEvent<ApiServerInfo>("api-server-ready", (info) => {
      setApiInfo(info);
    }).then((u) => unlisteners.push(u));

    listenEvent<EdgeDockState>("edge-dock-state", (ev) => {
      setEdgeDockState(ev);
    }).then((u) => unlisteners.push(u));

    listenEvent<TaskProgressEvent>("task-progress", (ev) => {
      if (progressClearTimerRef.current) {
        window.clearTimeout(progressClearTimerRef.current);
        progressClearTimerRef.current = null;
      }
      setTaskProgress(ev);
      if (ev.done) {
        setCancellingTask(false);
        if (ev.cancelled) {
          setTaskProgress(null);
          return;
        }
        progressClearTimerRef.current = window.setTimeout(() => {
          setTaskProgress(null);
          progressClearTimerRef.current = null;
        }, 900);
      }
    }).then((u) => unlisteners.push(u));

    listenEvent<{
      fontId: string;
      stage: "downloading" | "activating" | "applying";
      targetApp?: string | null;
    }>("apply-font-progress", (ev) => {
      setApplyStatus((prev) => {
        if (!prev || prev.fontId !== ev.fontId) return prev;
        if (prev.stage === "done" || prev.stage === "error") return prev;
        return {
          ...prev,
          stage: ev.stage,
          targetApp: ev.targetApp || prev.targetApp,
        };
      });
    }).then((u) => unlisteners.push(u));

    listenEvent("global-shortcut-pin", () => {
      setMiniMode((prev) => {
        const next = !prev;
        if (next) {
          windowControls
            .getBounds()
            .then((b) => {
              restoreBoundsRef.current = b;
            })
            .catch(() => {});
          setDetailFontId(null);
          windowControls.setMiniMode(true).catch(() => {});
        } else {
          windowControls
            .setMiniMode(false, restoreBoundsRef.current)
            .catch(() => {});
        }
        return next;
      });
      callbacksRef.current.notify(callbacksRef.current.t("toast.globalPinActive"));
    }).then((u) => unlisteners.push(u));

    return () => {
      for (const u of unlisteners) u();
    };
  }, []);

  // Capture unhandled frontend runtime errors into the persistent app log
  useEffect(() => {
    const onError = (ev: ErrorEvent) => {
      void appendAppLog(
        "ERROR",
        "frontend",
        `${ev.message || "Unhandled error"} (${ev.filename || ""}:${ev.lineno || 0})`
      );
    };
    const onRejection = (ev: PromiseRejectionEvent) => {
      const reason =
        ev.reason instanceof Error
          ? `${ev.reason.message}`
          : String(ev.reason ?? "Unhandled rejection");
      void appendAppLog("ERROR", "frontend", `Promise rejection: ${reason}`);
    };
    window.addEventListener("error", onError);
    window.addEventListener("unhandledrejection", onRejection);
    return () => {
      window.removeEventListener("error", onError);
      window.removeEventListener("unhandledrejection", onRejection);
    };
  }, []);

  // Refresh fonts whenever query/filter/sort changes
  useEffect(() => {
    const timer = window.setTimeout(() => {
      refreshLibrary();
    }, 90);
    return () => window.clearTimeout(timer);
  }, [refreshLibrary]);

  // If ?detail=1 or right inspector is open on startup, auto-select first loaded font
  useEffect(() => {
    if ((urlOverrides.detail || rightPanelOpen) && !detailFontId && fonts.length > 0) {
      setSelectedFontId(fonts[0].id);
      setDetailFontId(fonts[0].id);
    }
  }, [urlOverrides.detail, rightPanelOpen, detailFontId, fonts]);

  // Tauri native drag-and-drop font / folder / zip / design document import
  useEffect(() => {
    let cancelled = false;
    let unlisten: (() => void) | null = null;
    subscribeTauriDragDrop(
      (hovering, paths, position) => {
        if (cancelled) return;
        setDragHovering(hovering);
        if (!hovering) {
          setDragHoverKind("mixed");
          setDragHoverDocName(null);
          setExternalDropTarget(null);
          return;
        }
        if (paths && paths.length > 0) {
          const cleanPaths = paths.map((p) => p.trim()).filter(Boolean);
          const docPaths = cleanPaths.filter((p) => DOC_EXT_RE.test(p));
          const imgPaths = cleanPaths.filter((p) => IMAGE_EXT_RE.test(p));
          const allFontOrZip =
            cleanPaths.length > 0 &&
            cleanPaths.every((p) => /\.(ttf|otf|ttc|woff2|zip)$/i.test(p));
          if (docPaths.length > 0) {
            const firstName = docPaths[0].split(/[\\/]/).pop() || docPaths[0];
            setDragHoverKind("doc");
            setDragHoverDocName(
              docPaths.length > 1
                ? t("drop.matchMultiLabel", { first: firstName, count: docPaths.length })
                : firstName
            );
          } else if (imgPaths.length > 0 && imgPaths.length === cleanPaths.length) {
            const firstName = imgPaths[0].split(/[\\/]/).pop() || imgPaths[0];
            setDragHoverKind("image");
            setDragHoverDocName(firstName);
          } else if (allFontOrZip) {
            setDragHoverKind("font");
            setDragHoverDocName(null);
          } else {
            setDragHoverKind("folder");
            setDragHoverDocName(null);
          }
        }
        if (position) {
          setExternalDropTarget(folderDropTargetAt(position.x, position.y));
        }
      },
      async (paths, position) => {
        if (cancelled) return;
        const hitFolder = position ? folderDropTargetAt(position.x, position.y) : null;
        setExternalDropTarget(null);
        const cleanPaths = paths.map((p) => p.trim()).filter(Boolean);
        if (cleanPaths.length === 0) return;
        const docPaths = cleanPaths.filter((p) => DOC_EXT_RE.test(p));
        const imgPaths = cleanPaths.filter((p) => IMAGE_EXT_RE.test(p));
        const otherPaths = cleanPaths.filter((p) => !DOC_EXT_RE.test(p) && !IMAGE_EXT_RE.test(p));
        void appendAppLog(
          "INFO",
          "drag-drop",
          `Dropped ${cleanPaths.length} path(s): docs=${docPaths.length}, imgs=${imgPaths.length}, other=${otherPaths.length}${hitFolder ? `, target=${hitFolder.folderName}` : ""}`
        );

        if (imgPaths.length > 0) {
          try {
            const dataUrl = await readLocalImageDataUrl(imgPaths[0]);
            setPendingMatchImageSrc(dataUrl);
            setImageMatchOpen(true);
          } catch (err) {
            notify(String(err));
          }
        }

        if (docPaths.length > 0) {
          const extractedDocs: Array<{
            fileName: string;
            path?: string | null;
            fontNames: string[];
            fontUsages?: Record<string, FontUsageRef[]>;
            fontUsageCounts?: Record<string, number>;
          }> = [];
          for (const docPath of docPaths) {
            try {
              const docRes = await extractDocumentFontsFromPath(docPath);
              extractedDocs.push({
                fileName: docRes.fileName,
                path: docPath,
                fontNames: docRes.fontNames,
                fontUsages: docRes.fontUsages,
                fontUsageCounts: docRes.fontUsageCounts,
              });
            } catch (err) {
              notify(String(err));
            }
          }
          if (extractedDocs.length > 0) {
            const mergedNames = mergeUniqueFontNames(
              extractedDocs.map((d) => d.fontNames)
            );
            let autoActivated = 0;
            if (mergedNames.length > 0 && isTauriRuntime()) {
              try {
                const wantKeys = new Set(
                  mergedNames.map((n) => normalizeMatchFontKey(n)).filter(Boolean)
                );
                const allLocal = await queryFonts({ limit: 50000 });
                const matchedIds: string[] = [];
                for (const f of allLocal) {
                  if (
                    f.isInstalled ||
                    f.isActivated ||
                    f.filePath.startsWith("cloud://") ||
                    f.filePath.startsWith("public://")
                  ) {
                    continue;
                  }
                  const candidates = [
                    f.postscriptName,
                    f.displayName,
                    f.familyEn,
                    f.familyZh || "",
                    f.fullName,
                    ...(f.nameAliases || []),
                  ];
                  if (candidates.some((c) => wantKeys.has(normalizeMatchFontKey(c)))) {
                    matchedIds.push(f.id);
                  }
                }
                if (matchedIds.length > 0) {
                  const actRes = await batchSetFontsActivated({
                    fontIds: matchedIds,
                    activated: true,
                  });
                  autoActivated = actRes.changed;
                  if (autoActivated > 0) {
                    void refreshLibrary();
                  }
                }
              } catch {
                // fallback silently to manual resolve dialog
              }
            }
            setResolveInitialDocs(extractedDocs);
            setResolveInitialNames(mergedNames);
            setResolveDocName(extractedDocs[0].fileName);
            setResolveDocPath(extractedDocs[0].path || null);
            setFontResolveOpen(true);
            if (autoActivated > 0) {
              notify(
                t("resolve.docAutoActivated", {
                  name: extractedDocs[0].fileName,
                  total: mergedNames.length,
                  activated: autoActivated,
                })
              );
            } else if (extractedDocs.length === 1) {
              notify(
                mergedNames.length > 0
                  ? t("resolve.docExtracted", {
                      name: extractedDocs[0].fileName,
                      count: mergedNames.length,
                    })
                  : t("resolve.docEmpty", { name: extractedDocs[0].fileName })
              );
            } else {
              notify(
                mergedNames.length > 0
                  ? t("resolve.docMultiExtracted", {
                      files: extractedDocs.length,
                      count: mergedNames.length,
                    })
                  : t("resolve.docMultiEmpty", { files: extractedDocs.length })
              );
            }
          }
        }

        if (otherPaths.length === 0) return;

        // If dropped directly onto a watched folder/subfolder in the sidebar, OR dropped font/zip
        // files onto the main area while viewing a watched folder, copy & auto-rename to internal name.
        const curFilter = filterRef.current;
        const allFontOrZipFiles = otherPaths.every((p) =>
          /\.(ttf|otf|ttc|woff2|zip)$/i.test(p)
        );
        let folderTarget: FolderDropTarget | null = hitFolder;
        if (
          !folderTarget &&
          allFontOrZipFiles &&
          curFilter.kind === "folder" &&
          !curFilter.folderId.startsWith("browser:")
        ) {
          const activeFolder = foldersRef.current.find((f) => f.id === curFilter.folderId);
          if (activeFolder) {
            folderTarget = {
              folderId: activeFolder.id,
              targetDir: curFilter.subfolderPath || activeFolder.path,
              folderName: curFilter.label,
            };
          }
        }

        try {
          if (folderTarget) {
            const report = await importFontsToFolder(
              folderTarget.folderId,
              otherPaths,
              folderTarget.targetDir
            );
            await refreshLibrary();
            if (report.copiedCount > 0) {
              const sample = report.renamedFiles[0] || "";
              notify(
                report.copiedCount === 1 && sample
                  ? t("notice.copiedSingleToFolder", {
                      name: sample,
                      folder: folderTarget.folderName,
                    })
                  : t("notice.copiedManyToFolder", {
                      count: report.copiedCount,
                      folder: folderTarget.folderName,
                    })
              );
            } else if (report.skippedDuplicateCount > 0) {
              notify(
                t("notice.copiedDuplicateSkipped", {
                  count: report.skippedDuplicateCount,
                  folder: folderTarget.folderName,
                })
              );
            } else {
              notify(t("notice.noFontFilesDropped"));
            }
            return;
          }

          const report = await importDroppedPaths(otherPaths);
          await refreshLibrary();
          if (report.addedOrUpdated > 0) {
            notify(
              t("notice.importedPaths", {
                count: report.addedOrUpdated,
                total: report.totalFonts,
              })
            );
          } else if (!allFontOrZipFiles) {
            notify(t("notice.folderAdded", { count: 0 }));
          } else {
            notify(t("notice.noFontFilesDropped"));
          }
        } catch (err) {
          notify(String(err));
        }
      }
    )
      .then((u) => {
        if (cancelled) {
          u();
          return;
        }
        unlisten = u;
      })
      .catch(() => {});

    return () => {
      cancelled = true;
      if (unlisten) unlisten();
    };
  }, [notify, refreshLibrary, t]);

  // Track window maximize state
  useEffect(() => {
    const check = () => {
      windowControls.isMaximized().then(setIsMaximized).catch(() => {});
    };
    check();
    window.addEventListener("resize", check);
    return () => window.removeEventListener("resize", check);
  }, []);

  // Drag-resize left and right columns
  useEffect(() => {
    if (!resizingSide) return;
    const prevCursor = document.body.style.cursor;
    const prevSelect = document.body.style.userSelect;
    document.body.style.cursor = "col-resize";
    document.body.style.userSelect = "none";

    const onMouseMove = (e: MouseEvent) => {
      const container = workspaceRowRef.current;
      if (!container) return;
      const rect = container.getBoundingClientRect();
      if (resizingSide === "left") {
        const maxAllowed = Math.min(
          LEFT_MAX,
          rect.width - CENTER_MIN - (rightPanelOpen ? rightWidthRef.current : 0)
        );
        const clamped = Math.max(
          LEFT_MIN,
          Math.min(Math.max(LEFT_MIN, maxAllowed), Math.round(e.clientX - rect.left))
        );
        leftWidthRef.current = clamped;
        setLeftWidth(clamped);
      } else {
        const actualLeftWidth = leftCollapsedRef.current
          ? 52
          : (leftWidthRef.current ??
            Math.round(sidebarRef.current?.getBoundingClientRect().width ?? LEFT_DEFAULT));
        const maxAllowed = Math.min(
          RIGHT_MAX,
          rect.width - CENTER_MIN - actualLeftWidth
        );
        const clamped = Math.max(
          RIGHT_MIN,
          Math.min(Math.max(RIGHT_MIN, maxAllowed), Math.round(rect.right - e.clientX))
        );
        rightWidthRef.current = clamped;
        setRightWidth(clamped);
      }
    };

    const onMouseUp = () => {
      if (typeof window !== "undefined") {
        if (leftWidthRef.current != null) {
          window.localStorage.setItem(LEFT_WIDTH_KEY, String(leftWidthRef.current));
        }
        window.localStorage.setItem(RIGHT_WIDTH_KEY, String(rightWidthRef.current));
      }
      setResizingSide(null);
    };

    window.addEventListener("mousemove", onMouseMove);
    window.addEventListener("mouseup", onMouseUp);
    return () => {
      document.body.style.cursor = prevCursor;
      document.body.style.userSelect = prevSelect;
      window.removeEventListener("mousemove", onMouseMove);
      window.removeEventListener("mouseup", onMouseUp);
    };
  }, [resizingSide, rightPanelOpen]);

  const setRightPanelVisible = useCallback(
    (nextOrUpdater: boolean | ((prev: boolean) => boolean)) => {
      const prev = rightPanelOpenRef.current;
      const next =
        typeof nextOrUpdater === "function" ? nextOrUpdater(prev) : nextOrUpdater;
      if (next === prev) return;
      rightPanelOpenRef.current = next;
      setRightPanelOpen(next);
      if (!miniModeRef.current) {
        if (next) {
          void windowControls
            .adjustWidth(rightWidthRef.current)
            .then((meta) => {
              rightPanelResizeMetaRef.current = meta;
            })
            .catch(() => {});
        } else {
          const meta = rightPanelResizeMetaRef.current;
          rightPanelResizeMetaRef.current = null;
          const shrink = meta?.wasClamped
            ? Math.max(0, meta.appliedDelta)
            : rightWidthRef.current;
          const restoreShiftX = meta ? -meta.shiftedX : 0;
          void windowControls.adjustWidth(-shrink, restoreShiftX).catch(() => {});
        }
      }
    },
    []
  );

  const handleToggleMiniMode = useCallback(async () => {
    const next = !miniMode;
    if (next) {
      restoreBoundsRef.current = await windowControls.getBounds();
      setDetailFontId(null);
      setMiniMode(true);
      await windowControls.setMiniMode(true);
    } else {
      setMiniMode(false);
      await windowControls.setMiniMode(false, restoreBoundsRef.current);
    }
  }, [miniMode]);

  const navStateRef = useRef<{
    filteredFonts: FontRecord[];
    selectedFontId: string | null;
    selectedFontObj: FontRecord | null;
    hoveredFont: FontRecord | null;
    quickPreviewOpen: boolean;
    applyFont: (f: FontRecord) => void;
    modalOpen: boolean;
    anyOverlayOpen: boolean;
  }>({
    filteredFonts: [],
    selectedFontId: null,
    selectedFontObj: null,
    hoveredFont: null,
    quickPreviewOpen: false,
    applyFont: () => {},
    modalOpen: false,
    anyOverlayOpen: false,
  });

  // Global keyboard shortcuts & arrow-key font navigation
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        // The toolbar may be hidden by scrolling; a hidden input can't take focus.
        setToolbarHidden(false);
        requestAnimationFrame(() => {
          searchInputRef.current?.focus();
          searchInputRef.current?.select();
        });
        return;
      }
      if ((e.ctrlKey || e.metaKey) && e.shiftKey && e.key.toLowerCase() === "l") {
        e.preventDefault();
        setCuratorOpen(true);
        return;
      }
      if ((e.ctrlKey || e.metaKey) && e.shiftKey && e.key.toLowerCase() === "m") {
        e.preventDefault();
        handleToggleMiniMode();
        return;
      }
      if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === "b") {
        e.preventDefault();
        handleToggleLeftCollapsed();
        return;
      }
      if ((e.ctrlKey || e.metaKey) && (e.key === "\\" || e.code === "Backslash")) {
        e.preventDefault();
        setRightPanelVisible((v) => !v);
        return;
      }

      const target = e.target as HTMLElement | null;
      const tag = target?.tagName;
      if (
        tag === "INPUT" ||
        tag === "TEXTAREA" ||
        tag === "SELECT" ||
        target?.isContentEditable ||
        navStateRef.current.modalOpen
      ) {
        return;
      }

      if ((e.ctrlKey || e.metaKey) && !e.altKey) {
        const k = e.key;
        if (k === "=" || k === "+" || k === "-" || k === "0") {
          e.preventDefault();
          const cur = settingsRef.current.previewSize || PREVIEW_SIZE_DEFAULT;
          const next =
            k === "0"
              ? PREVIEW_SIZE_DEFAULT
              : clampPreviewSize(cur + (k === "-" ? -PREVIEW_SIZE_STEP : PREVIEW_SIZE_STEP));
          if (next !== cur) {
            // update the ref now so key-repeat doesn't read a stale size before re-render
            settingsRef.current = { ...settingsRef.current, previewSize: next };
            void persistSettings(settingsRef.current);
          }
          return;
        }
      }

      const list = navStateRef.current.filteredFonts;
      if (list.length === 0) return;

      if ((e.ctrlKey || e.metaKey) && !e.shiftKey && e.key.toLowerCase() === "a") {
        e.preventDefault();
        setSelectedFontIds(list.map((f) => f.id));
        return;
      }

      if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        e.preventDefault();
        const curIdx = list.findIndex((f) => f.id === navStateRef.current.selectedFontId);
        const delta = e.key === "ArrowDown" ? 1 : -1;
        const nextIdx =
          curIdx < 0
            ? delta > 0
              ? 0
              : list.length - 1
            : Math.max(0, Math.min(list.length - 1, curIdx + delta));
        const nextFont = list[nextIdx];
        if (nextFont) {
          setSelectedFontId(nextFont.id);
          setDetailFontId(nextFont.id);
        }
      } else if (e.key === "Enter" && !e.shiftKey && !e.ctrlKey && !e.metaKey) {
        const cur = navStateRef.current.selectedFontObj;
        if (cur) {
          e.preventDefault();
          navStateRef.current.applyFont(cur);
        }
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [handleToggleMiniMode, handleToggleLeftCollapsed, setRightPanelVisible, persistSettings]);

  // Ctrl/Cmd+C in main font list copies selected local font file(s) to OS clipboard.
  useEffect(() => {
    const onCopyShortcut = (e: KeyboardEvent) => {
      if (!(e.ctrlKey || e.metaKey) || e.shiftKey || e.altKey) return;
      if (e.key.toLowerCase() !== "c") return;
      const active = document.activeElement as HTMLElement | null;
      const tag = active?.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || active?.isContentEditable) {
        return;
      }
      if (window.getSelection()?.toString().trim()) return;
      if (
        settingsOpen ||
        curatorOpen ||
        fontResolveOpen ||
        auditOpen ||
        migrationOpen ||
        compareOpen ||
        imageMatchOpen ||
        aiDialogOpen ||
        updateDialogOpen ||
        syncConfirmOpen ||
        apiDocsOpen
      ) {
        return;
      }
      const idSet = new Set<string>(
        selectedFontIds.length > 0
          ? selectedFontIds
          : selectedFontId
            ? [selectedFontId]
            : []
      );
      if (idSet.size === 0) return;
      const localPaths = fonts
        .filter((f) => idSet.has(f.id))
        .map((f) => f.filePath)
        .filter(
          (p) =>
            Boolean(p) &&
            !p.startsWith("cloud://") &&
            !p.startsWith("public://") &&
            !p.startsWith("blob:")
        );
      if (localPaths.length === 0) return;
      e.preventDefault();
      copyFontFilesToClipboard(localPaths)
        .then((count) => {
          notify(
            count > 1
              ? t("notice.copiedFontFilesMulti", { count })
              : t("notice.copiedFontFile")
          );
        })
        .catch((err) => notify(String(err)));
    };
    window.addEventListener("keydown", onCopyShortcut);
    return () => window.removeEventListener("keydown", onCopyShortcut);
  }, [
    fonts,
    selectedFontId,
    selectedFontIds,
    settingsOpen,
    curatorOpen,
    fontResolveOpen,
    auditOpen,
    migrationOpen,
    compareOpen,
    imageMatchOpen,
    aiDialogOpen,
    updateDialogOpen,
    syncConfirmOpen,
    apiDocsOpen,
    notify,
    t,
  ]);

  // Global Ctrl+V image paste opens Find Font by Image dialog when no modal is open.
  useEffect(() => {
    const onGlobalPaste = (e: ClipboardEvent) => {
      if (navStateRef.current.modalOpen) return;
      const items = Array.from(e.clipboardData?.items || []);
      const imgItem = items.find((it) => it.type.startsWith("image/"));
      const fileFallback = Array.from(e.clipboardData?.files || []).find(
        (f) => f.type.startsWith("image/") || IMAGE_EXT_RE.test(f.name)
      );
      const blob = imgItem?.getAsFile() || fileFallback;
      if (!blob) return;
      const active = document.activeElement as HTMLElement | null;
      const tag = active?.tagName;
      const hasPlainText = Boolean(e.clipboardData?.getData("text/plain"));
      if (
        hasPlainText &&
        (tag === "INPUT" || tag === "TEXTAREA" || active?.isContentEditable)
      ) {
        return;
      }
      e.preventDefault();
      const reader = new FileReader();
      reader.onload = () => {
        if (typeof reader.result === "string") {
          setPendingMatchImageSrc(reader.result);
          setImageMatchOpen(true);
        }
      };
      reader.readAsDataURL(blob);
    };
    window.addEventListener("paste", onGlobalPaste);
    return () => window.removeEventListener("paste", onGlobalPaste);
  }, []);

  // Hovering a font in the list + pressing Space opens the detailed Quick Preview modal.
  // Closing on Space / Esc is handled by FontQuickPreviewModal itself.
  useEffect(() => {
    const onSpacePreview = (e: KeyboardEvent) => {
      if (e.isComposing || e.repeat) return;
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      if (e.code !== "Space" && e.key !== " ") return;
      if (navStateRef.current.quickPreviewOpen) return;
      if (navStateRef.current.anyOverlayOpen) return;
      const target = e.target as HTMLElement | null;
      const tag = target?.tagName;
      if (
        tag === "INPUT" ||
        tag === "TEXTAREA" ||
        tag === "SELECT" ||
        target?.isContentEditable
      ) {
        return;
      }
      const hovered = navStateRef.current.hoveredFont;
      if (!hovered) return;
      e.preventDefault();
      e.stopPropagation();
      dismissSearchOverviewNow();
      setQuickPreviewFontId(hovered.id);
    };
    window.addEventListener("keydown", onSpacePreview, true);
    return () => window.removeEventListener("keydown", onSpacePreview, true);
  }, []);

  // Hold Alt to peek with the magnifier; release (or leave the window) to hide it.
  useEffect(() => {
    const onDown = (e: KeyboardEvent) => {
      if (e.key !== "Alt" || e.repeat || e.ctrlKey || e.metaKey || e.shiftKey) return;
      if (navStateRef.current.modalOpen) return;
      e.preventDefault(); // keep WebView2 from moving focus to the (non-existent) menu bar
      setAltLoupe(true);
    };
    const onUp = (e: KeyboardEvent) => {
      if (e.key === "Alt") {
        e.preventDefault();
        setAltLoupe(false);
      }
    };
    const onBlur = () => setAltLoupe(false);
    window.addEventListener("keydown", onDown);
    window.addEventListener("keyup", onUp);
    window.addEventListener("blur", onBlur);
    return () => {
      window.removeEventListener("keydown", onDown);
      window.removeEventListener("keyup", onUp);
      window.removeEventListener("blur", onBlur);
    };
  }, []);

  // Ctrl + mouse wheel over the font list changes the preview size (instead of page zoom).
  useEffect(() => {
    let acc = 0;
    const onWheel = (e: WheelEvent) => {
      if (!(e.ctrlKey || e.metaKey) || navStateRef.current.modalOpen) return;
      const target = e.target as HTMLElement | null;
      if (!target?.closest("[data-font-list-area]")) return;
      e.preventDefault();
      acc += e.deltaY;
      if (Math.abs(acc) < 40) return;
      const dir = acc < 0 ? 1 : -1;
      acc = 0;
      const cur = settingsRef.current.previewSize || PREVIEW_SIZE_DEFAULT;
      const next = clampPreviewSize(cur + dir * PREVIEW_SIZE_STEP);
      if (next !== cur) {
        settingsRef.current = { ...settingsRef.current, previewSize: next };
        void persistSettings(settingsRef.current);
      }
    };
    window.addEventListener("wheel", onWheel, { passive: false });
    return () => window.removeEventListener("wheel", onWheel);
  }, [persistSettings]);

  const cycleTheme = () => {
    const order: ThemeMode[] = ["dark", "light", "paper"];
    const idx = order.indexOf(settings.theme);
    const nextTheme = order[(idx + 1) % order.length];
    persistSettings({ ...settings, theme: nextTheme });
  };

  const handleRescanAll = async () => {
    setScanning(true);
    try {
      const report = await rescanAllFonts();
      await refreshLibrary();
      notify(
        t("notice.scanDone", {
          total: report.totalFonts,
          ms: report.durationMs,
        })
      );
    } catch (err) {
      notify(String(err));
    } finally {
      setScanning(false);
    }
  };

  const handleAddFolder = async () => {
    if (!isTauriRuntime()) {
      setFolderPickerOpen(true);
      return;
    }
    try {
      const res = await pickAndAddFolder();
      if (!res) return;
      const [folder, report] = res;
      await refreshLibrary();
      notify(
        t("notice.folderAdded", {
          name: folder.name,
          count: report.addedOrUpdated,
        })
      );
    } catch (err) {
      notify(String(err));
    }
  };

  const handleAddedBrowserBundle = (bundle: BrowserFolderBundle) => {
    setBrowserFolders((prev) => [...prev, bundle.folder]);
    setBrowserFonts((prev) => [...bundle.fonts, ...prev]);
    setFilter({
      kind: "folder",
      folderId: bundle.folder.id,
      label: bundle.folder.name,
    });
    notify(
      t("notice.browserFolderLoaded", {
        name: bundle.folder.name,
        count: bundle.fonts.length,
      })
    );
  };

  const handleRescanFolder = async (folderId: string, subfolderPath?: string) => {
    if (folderId.startsWith("browser_")) {
      notify(t("notice.browserRescanHint"));
      return;
    }
    try {
      const report = await rescanFolder(folderId, subfolderPath);
      await refreshLibrary();
      notify(t("notice.folderRescanned", { count: report.addedOrUpdated }));
    } catch (err) {
      notify(String(err));
    }
  };

  const handleRemoveFolder = async (folderId: string) => {
    if (folderId.startsWith("browser_")) {
      setBrowserFolders((prev) => prev.filter((f) => f.id !== folderId));
      setBrowserFonts((prev) => prev.filter((f) => f.folderId !== folderId));
      if (filter.kind === "folder" && filter.folderId === folderId) {
        setFilter({ kind: "all" });
      }
      notify(t("notice.browserFolderRemoved"));
      return;
    }
    try {
      await removeWatchedFolder(folderId);
      if (filter.kind === "folder" && filter.folderId === folderId) {
        setFilter({ kind: "all" });
      }
      await refreshLibrary();
      notify(t("notice.folderRemoved"));
    } catch (err) {
      notify(String(err));
    }
  };

  const handleCreateCollection = async (name: string, color?: string | null) => {
    try {
      const col = await createCollection(name, color);
      await refreshLibrary();
      notify(t("notice.collectionCreated", { name: col.name }));
    } catch (err) {
      notify(String(err));
    }
  };

  const handleUpdateCollection = async (
    collectionId: string,
    name: string,
    color?: string | null
  ) => {
    try {
      const updated = await updateCollection(collectionId, name, color);
      if (filter.kind === "collection" && filter.collectionId === collectionId) {
        setFilter({ kind: "collection", collectionId, label: updated.name });
      }
      await refreshLibrary();
      notify(t("notice.collectionUpdated", { name: updated.name }));
    } catch (err) {
      notify(String(err));
    }
  };

  const handleTogglePinCollection = async (
    collectionId: string,
    pinned: boolean
  ) => {
    setCollections((prev) =>
      prev
        .map((c) => (c.id === collectionId ? { ...c, pinned } : c))
        .sort((a, b) => {
          const ap = a.pinned ? 1 : 0;
          const bp = b.pinned ? 1 : 0;
          if (ap !== bp) return bp - ap;
          return (a.sortOrder ?? 0) - (b.sortOrder ?? 0) || a.createdAt - b.createdAt;
        })
    );
    try {
      await setCollectionPinned(collectionId, pinned);
      await refreshLibrary();
    } catch (err) {
      await refreshLibrary();
      notify(String(err));
    }
  };

  const handleReorderCollections = async (orderedIds: string[]) => {
    const orderMap = new Map(orderedIds.map((id, i) => [id, i + 1]));
    setCollections((prev) =>
      prev
        .map((c) => ({ ...c, sortOrder: orderMap.get(c.id) ?? c.sortOrder ?? 0 }))
        .sort((a, b) => {
          const ap = a.pinned ? 1 : 0;
          const bp = b.pinned ? 1 : 0;
          if (ap !== bp) return bp - ap;
          return (a.sortOrder ?? 0) - (b.sortOrder ?? 0) || a.createdAt - b.createdAt;
        })
    );
    try {
      await reorderCollections(orderedIds);
    } catch (err) {
      await refreshLibrary();
      notify(String(err));
    }
  };

  const handleDeleteCollection = async (collectionId: string) => {
    try {
      await deleteCollection(collectionId);
      if (filter.kind === "collection" && filter.collectionId === collectionId) {
        setFilter({ kind: "all" });
      }
      await refreshLibrary();
      notify(t("notice.collectionDeleted"));
    } catch (err) {
      notify(String(err));
    }
  };

  const handleSelectSidebarFilter = (next: SidebarFilter) => {
    setCuratorOpen(false);
    setFilter(next);
    if (next.kind === "folder" && !next.folderId.startsWith("browser:")) {
      lastCuratorFolderScopeRef.current = next.subfolderPath
        ? `sub:${next.subfolderPath}`
        : next.folderId;
    } else if (next.kind === "system") {
      lastCuratorFolderScopeRef.current = "system";
    } else if (next.kind === "all") {
      lastCuratorFolderScopeRef.current = "all";
    }
    if (next.kind === "recent") {
      setSortMode("recent");
    } else if (next.kind === "cloud") {
      setToolbarHidden(false);
      void silentRefreshPublicCatalog(settingsRef.current, 20_000);
    }
  };

  const handleExportCollection = async (collectionId: string, collectionName: string) => {
    try {
      const report = await exportCollectionZip(collectionId, collectionName);
      if (report) {
        notify(
          t("toast.exportZipSuccess", {
            name: report.collectionName,
            count: report.exportedCount,
          })
        );
      }
    } catch (err) {
      notify(t("toast.exportZipError", { error: String(err) }));
    }
  };

  const handleBatchActivateCollection = async (
    collectionId: string,
    collectionName: string,
    activated: boolean
  ) => {
    try {
      const res = await batchSetFontsActivated({ collectionId, activated });
      await refreshLibrary();
      notify(
        activated
          ? t("batchAct.activatedToast", { name: collectionName, count: res.changed })
          : t("batchAct.deactivatedToast", { name: collectionName, count: res.changed })
      );
    } catch (err) {
      notify(String(err));
    }
  };

  const handleBatchActivateFolder = async (
    folder: WatchedFolder,
    activated: boolean,
    subfolderPath?: string
  ) => {
    try {
      const label = subfolderPath
        ? subfolderPath.replace(/\\/g, "/").split("/").filter(Boolean).pop() || folder.name
        : folder.name;
      const res = await batchSetFontsActivated({
        folderId: folder.id,
        subfolderPath,
        activated,
      });
      await refreshLibrary();
      notify(
        activated
          ? t("batchAct.activatedToast", { name: label, count: res.changed })
          : t("batchAct.deactivatedToast", { name: label, count: res.changed })
      );
    } catch (err) {
      notify(String(err));
    }
  };

  const handleToggleCompare = (fontId: string) => {
    setCompareIds((prev) => {
      if (prev.includes(fontId)) {
        return prev.filter((id) => id !== fontId);
      }
      if (prev.length >= 5) {
        notify(t("toast.compareLimit"));
        return prev;
      }
      return [...prev, fontId];
    });
  };

  const handleCancelTask = async () => {
    setCancellingTask(true);
    try {
      await cancelBackgroundTask();
    } catch (err) {
      notify(String(err));
      setCancellingTask(false);
    }
  };

  const scheduleClearApplyStatus = useCallback((seq: number, delayMs: number) => {
    if (applyClearTimerRef.current !== null) {
      window.clearTimeout(applyClearTimerRef.current);
    }
    applyClearTimerRef.current = window.setTimeout(() => {
      setApplyStatus((prev) => (prev && prev.seq === seq ? null : prev));
      applyClearTimerRef.current = null;
    }, delayMs);
  }, []);

  const handleApplyFont = async (font: FontRecord) => {
    const targetMode = settings.targetMode;
    const flightKey = `${font.id}::${targetMode}`;
    // Ignore duplicate clicks on the exact same font while it is already being applied;
    // clicking a different font immediately proceeds and supersedes the older request on the backend.
    if (applyInFlightKeyRef.current === flightKey) {
      return;
    }
    applyInFlightKeyRef.current = flightKey;

    const seq = ++applySeqRef.current;
    if (applyClearTimerRef.current !== null) {
      window.clearTimeout(applyClearTimerRef.current);
      applyClearTimerRef.current = null;
    }
    const wasCloud = font.filePath.startsWith("cloud://");
    const initialStage: "downloading" | "activating" | "applying" = wasCloud
      ? "downloading"
      : !font.isInstalled && !font.isActivated
        ? "activating"
        : "applying";
    const resolvedTarget =
      targetMode && targetMode !== "auto"
        ? targetMode
        : targetApp.appKind && targetApp.appKind !== "unknown"
          ? targetApp.appKind
          : undefined;
    setApplyStatus({
      seq,
      fontId: font.id,
      fontName: font.displayName,
      stage: initialStage,
      targetApp: resolvedTarget,
    });
    try {
      invalidateFontFaceFailure(font.id);
      const res = await applyFont(font.id, targetMode);
      if (applySeqRef.current === seq) {
        setApplyStatus({
          seq,
          fontId: font.id,
          fontName: font.displayName,
          stage: res.ok ? "done" : "error",
          targetApp: res.targetApp || resolvedTarget,
          detail: res.message,
        });
        scheduleClearApplyStatus(seq, res.ok ? 3800 : 5000);
      }
      if (res.ok || res.activatedTemporarily) {
        const nowSec = Math.floor(Date.now() / 1000);
        setFonts((prev) =>
          prev.map((f) =>
            f.id === font.id
              ? {
                  ...f,
                  isActivated: f.isActivated || res.activatedTemporarily,
                  useCount: res.ok ? (f.useCount || 0) + 1 : f.useCount,
                  lastUsedAt: res.ok ? nowSec : f.lastUsedAt,
                }
              : f
          )
        );
        // Avoid blocking full-library reloads on every apply click; only refresh when order/path/filter changes.
        if (
          wasCloud ||
          sortMode === "recent" ||
          (res.activatedTemporarily && filter.kind === "activated")
        ) {
          void refreshLibrary();
        } else if (res.activatedTemporarily) {
          void getFontStats()
            .then((st) => setStats(st))
            .catch(() => {});
        }
      }
    } catch (err) {
      if (applySeqRef.current === seq) {
        setApplyStatus({
          seq,
          fontId: font.id,
          fontName: font.displayName,
          stage: "error",
          targetApp: resolvedTarget,
          detail: String(err),
        });
        scheduleClearApplyStatus(seq, 5000);
      }
      // If the font was unactivated/cloud before this attempt, backend may have downloaded/activated it
      // before the target-app step failed — sync library state in background so badges stay accurate.
      if (wasCloud || (!font.isInstalled && !font.isActivated)) {
        void refreshLibrary();
      }
    } finally {
      if (applySeqRef.current === seq) {
        applyInFlightKeyRef.current = null;
      }
    }
  };

  const handleToggleActivate = async (font: FontRecord) => {
    const seq = ++applySeqRef.current;
    if (applyClearTimerRef.current !== null) {
      window.clearTimeout(applyClearTimerRef.current);
      applyClearTimerRef.current = null;
    }
    const activating = !font.isActivated;
    setApplyStatus({
      seq,
      fontId: font.id,
      fontName: font.displayName,
      stage: activating && font.filePath.startsWith("cloud://") ? "downloading" : "activating",
    });
    try {
      invalidateFontFaceFailure(font.id);
      const updated = await setFontActivated(font.id, activating);
      await refreshLibrary();
      const msg = updated.isActivated
        ? t("notice.fontActivated", { name: updated.displayName })
        : t("notice.fontDeactivated", { name: updated.displayName });
      if (applySeqRef.current === seq) {
        setApplyStatus({
          seq,
          fontId: font.id,
          fontName: updated.displayName,
          stage: "done",
          detail: msg,
        });
        scheduleClearApplyStatus(seq, 3200);
      }
    } catch (err) {
      if (applySeqRef.current === seq) {
        setApplyStatus({
          seq,
          fontId: font.id,
          fontName: font.displayName,
          stage: "error",
          detail: String(err),
        });
        scheduleClearApplyStatus(seq, 4500);
      }
    }
  };

  const handleToggleFavorite = async (font: FontRecord) => {
    try {
      await setFontFavorite(font.id, !font.isFavorite);
      await refreshLibrary();
    } catch (err) {
      notify(String(err));
    }
  };

  const handleUpdateTags = async (fontId: string, tags: string[]) => {
    try {
      await setFontTags(fontId, tags);
      await refreshLibrary();
    } catch (err) {
      notify(String(err));
    }
  };

  const handleToggleCollection = async (
    fontId: string,
    collectionId: string,
    member: boolean
  ) => {
    try {
      await toggleFontCollection(fontId, collectionId, member);
      await refreshLibrary();
    } catch (err) {
      notify(String(err));
    }
  };

  /** Fonts toggled in/out of a collection from the context menu (supports multi-select). */
  const patchCachedFontCollection = (
    ids: string[],
    collectionId: string,
    member: boolean
  ) => {
    const idSet = new Set(ids);
    const applyIds = (cur: string[]) =>
      member
        ? cur.includes(collectionId)
          ? cur
          : [...cur, collectionId]
        : cur.filter((cid) => cid !== collectionId);
    for (const id of ids) {
      const cached = fontCacheRef.current.get(id);
      if (cached) {
        fontCacheRef.current.set(id, {
          ...cached,
          collectionIds: applyIds(cached.collectionIds),
        });
      }
    }
    setCtxMenu((prev) =>
      prev && idSet.has(prev.font.id)
        ? {
            ...prev,
            font: {
              ...prev.font,
              collectionIds: applyIds(prev.font.collectionIds),
            },
          }
        : prev
    );
  };

  const handleSetFontsCollection = async (
    collectionId: string,
    targetFonts: FontRecord[],
    member: boolean
  ) => {
    const name = collections.find((c) => c.id === collectionId)?.name || "";
    const local = targetFonts.filter((f) => !f.filePath.startsWith("blob:"));
    if (local.length === 0) return;
    const ids = local
      .filter((f) => (member ? !f.collectionIds.includes(collectionId) : f.collectionIds.includes(collectionId)))
      .map((f) => f.id);
    if (ids.length === 0) return;
    try {
      for (const id of ids) await toggleFontCollection(id, collectionId, member);
      patchCachedFontCollection(ids, collectionId, member);
      await refreshLibrary();
      notifyWithAction(
        member
          ? t("notice.addedToCollection", { count: ids.length, name })
          : t("notice.removedFromCollection", { count: ids.length, name }),
        {
          label: t("curator.undo"),
          run: () => {
            void (async () => {
              try {
                for (const id of ids) await toggleFontCollection(id, collectionId, !member);
                patchCachedFontCollection(ids, collectionId, !member);
                await refreshLibrary();
              } catch (err) {
                notify(String(err));
              }
            })();
          },
        }
      );
    } catch (err) {
      notify(String(err));
      await refreshLibrary();
    }
  };

  const handleCreateCollectionWithFonts = async (
    name: string,
    targetFonts: FontRecord[]
  ) => {
    const local = targetFonts.filter((f) => !f.filePath.startsWith("blob:"));
    try {
      const col = await createCollection(name);
      const ids = local.map((f) => f.id);
      for (const id of ids) await toggleFontCollection(id, col.id, true);
      patchCachedFontCollection(ids, col.id, true);
      await refreshLibrary();
      notify(
        ids.length > 0
          ? t("notice.createdAndAddedToCollection", { count: ids.length, name: col.name })
          : t("notice.collectionCreated", { name: col.name })
      );
    } catch (err) {
      notify(String(err));
    }
  };

  const handleQuickFilterFromDetail = (patch: Partial<AutoFilterState>) => {
    setToolbarHidden(false);
    setAutoFilters((prev) => ({ ...prev, ...patch }));
  };

  /** Fonts dragged from the list onto a sidebar collection. */
  const handleAddFontsToCollection = async (collectionId: string, dropped: FontRecord[]) => {
    const name = collections.find((c) => c.id === collectionId)?.name || "";
    // Browser-imported fonts (blob:) are not in the library database.
    const local = dropped.filter((f) => !f.filePath.startsWith("blob:"));
    if (local.length === 0) return;
    const ids = local.filter((f) => !f.collectionIds.includes(collectionId)).map((f) => f.id);
    if (ids.length === 0) {
      notify(t("notice.alreadyInCollection", { name }));
      return;
    }
    try {
      for (const id of ids) await toggleFontCollection(id, collectionId, true);
      await refreshLibrary();
      notifyWithAction(t("notice.addedToCollection", { count: ids.length, name }), {
        label: t("curator.undo"),
        run: () => {
          void (async () => {
            try {
              for (const id of ids) await toggleFontCollection(id, collectionId, false);
              await refreshLibrary();
            } catch (err) {
              notify(String(err));
            }
          })();
        },
      });
    } catch (err) {
      notify(String(err));
      await refreshLibrary();
    }
  };

  /** Fonts dragged from the list onto a sidebar watched folder or 2nd-level subfolder. */
  const handleCopyFontsToFolder = async (
    folderId: string,
    targetDir: string,
    folderName: string,
    dropped: FontRecord[]
  ) => {
    const candidates = dropped.filter((f) => !f.filePath.startsWith("blob:"));
    if (candidates.length === 0) return;
    try {
      const paths: string[] = [];
      for (const f of candidates) {
        if (f.filePath.startsWith("cloud://")) {
          if (isPublicDownloadBlocked(f)) continue;
          const downloadedPath = await downloadCloudFont(f.id);
          if (downloadedPath && !downloadedPath.startsWith("cloud://")) {
            paths.push(downloadedPath);
          }
        } else if (f.filePath) {
          paths.push(f.filePath);
        }
      }
      if (paths.length === 0) {
        notify(t("notice.noFontFilesDropped"));
        return;
      }
      const report = await importFontsToFolder(folderId, paths, targetDir);
      await refreshLibrary();
      if (report.copiedCount > 0) {
        const sample = report.renamedFiles[0] || "";
        notify(
          report.copiedCount === 1 && sample
            ? t("notice.copiedSingleToFolder", { name: sample, folder: folderName })
            : t("notice.copiedManyToFolder", {
                count: report.copiedCount,
                folder: folderName,
              })
        );
      } else if (report.skippedDuplicateCount > 0) {
        notify(
          t("notice.copiedDuplicateSkipped", {
            count: report.skippedDuplicateCount,
            folder: folderName,
          })
        );
      }
    } catch (err) {
      notify(String(err));
    }
  };

  const handleUpdateLicense = async (
    fontIds: string[],
    tier: LicenseTier,
    note: string | null,
    expiresAt: string | null,
    applyToFamily: boolean
  ) => {
    try {
      const updatedCount = await setFontsLicense({
        fontIds,
        licenseTier: tier,
        licenseNote: note,
        licenseExpiresAt: expiresAt,
        applyToFamily,
      });
      await refreshLibrary();
      notify(t("notice.licenseUpdated", { count: updatedCount }));
    } catch (err) {
      notify(String(err));
    }
  };

  const handleBatchCurate = useCallback(
    async (req: BatchCurateRequest): Promise<number> => {
      try {
        const count = await batchCurateFonts(req);
        await refreshLibrary();
        return count;
      } catch (err) {
        notify(String(err));
        return 0;
      }
    },
    [notify, refreshLibrary]
  );

  const handleBatchSetLicense = useCallback(
    async (
      targetFonts: FontRecord[],
      tier: LicenseTier | "reset_auto"
    ) => {
      if (targetFonts.length === 0) return;
      try {
        const ids = targetFonts.map((f) => f.id);
        const count =
          tier === "reset_auto"
            ? await batchCurateFonts({
                fontIds: ids,
                resetLicenseToAuto: true,
              })
            : await batchCurateFonts({
                fontIds: ids,
                licenseTier: tier,
                licenseSource: "manual",
              });
        await refreshLibrary();
        notify(t("notice.licenseUpdated", { count }));
      } catch (err) {
        notify(String(err));
      }
    },
    [notify, refreshLibrary, t]
  );

  const handleQuickSetLicense = async (
    font: FontRecord,
    tier: LicenseTier | "reset_auto"
  ) => {
    const targets = resolveContextTargets(font);
    await handleBatchSetLicense(targets, tier);
  };

  const openAiCheckForFonts = useCallback((targetFonts: FontRecord[]) => {
    if (targetFonts.length === 0) return;
    setAiTargetFonts(targetFonts);
    setAiDialogOpen(true);
  }, []);

  const handleApplyAiCopyrightResults = useCallback(
    async (
      results: AiFontLicenseResult[],
      applyToFamily: boolean,
      asManual = false
    ) => {
      if (results.length === 0) return;
      try {
        for (const item of results) {
          const targetIds =
            applyToFamily && item.familyFontIds?.length
              ? item.familyFontIds
              : [item.fontId];
          await batchCurateFonts({
            fontIds: targetIds,
            applyToFamily,
            licenseTier: item.licenseTier,
            licenseSource: asManual ? "manual" : "ai",
            licenseNote: item.recordedNote,
            styleOverride: item.styleCategory || null,
            brandOverride: item.brandCategory || null,
            scriptOverride: item.scriptCategory || null,
            tags: item.tags?.length ? item.tags : null,
            mergeTags: true,
          });
        }
        await refreshLibrary();
        notify(t("notice.aiCopyrightRecorded", { count: results.length }));
      } catch (err) {
        notify(String(err));
      }
    },
    [notify, refreshLibrary, t]
  );

  const handleUpdateFolderOptions = async (
    folderId: string,
    opts: {
      defaultLicenseTier?: string | null;
      clearDefaultLicense?: boolean;
      syncToCloud?: boolean;
      metadataOnly?: boolean;
      defaultStyle?: string | null;
      clearDefaultStyle?: boolean;
      defaultBrand?: string | null;
      clearDefaultBrand?: boolean;
      defaultTags?: string[];
      applyToExisting?: boolean;
    }
  ) => {
    try {
      await setFolderOptions({ folderId, ...opts });
      await refreshLibrary();
      notify(t("notice.folderOptionsUpdated"));
    } catch (err) {
      notify(String(err));
    }
  };

  const handleConfirmRenameFile = async (font: FontRecord, newName: string) => {
    const updated = await renameFontFile(font.id, newName);
    await refreshLibrary();
    notify(t("notice.fontRenamed", { name: updated.fileName }));
  };

  const handleSaveFolderRemark = async (
    folder: WatchedFolder,
    nextName: string
  ) => {
    const trimmed = nextName.trim();
    if (folder.id.startsWith("browser:")) {
      const updatedName = trimmed || folder.name;
      setBrowserFolders((prev) =>
        prev.map((f) => (f.id === folder.id ? { ...f, name: updatedName } : f))
      );
      if (filter.kind === "folder" && filter.folderId === folder.id) {
        setFilter({ kind: "folder", folderId: folder.id, label: updatedName });
      }
      notify(t("notice.folderRemarkUpdated"));
      return;
    }
    try {
      const updated = await setFolderOptions({
        folderId: folder.id,
        name: trimmed,
      });
      await refreshLibrary();
      if (filter.kind === "folder" && filter.folderId === folder.id) {
        setFilter({ kind: "folder", folderId: folder.id, label: updated.name });
      }
      notify(t("notice.folderRemarkUpdated"));
    } catch (err) {
      notify(String(err));
    }
  };

  // Disable default browser/WebView context menu outside editable inputs
  useEffect(() => {
    const onContextMenu = (e: MouseEvent) => {
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === "INPUT" ||
          target.tagName === "TEXTAREA" ||
          target.isContentEditable)
      ) {
        return;
      }
      e.preventDefault();
    };
    window.addEventListener("contextmenu", onContextMenu);
    return () => window.removeEventListener("contextmenu", onContextMenu);
  }, []);

  const privateCloudConfigured = useMemo(
    () => isPrivateCloudConfigured(settings),
    [settings]
  );
  const publicCatalogReady = useMemo(
    () => isPublicCatalogConfigured(settings),
    [settings]
  );

  const resolveContextTargets = (primaryFont: FontRecord): FontRecord[] => {
    const useMulti =
      selectedFontIds.length > 1 && selectedFontIds.includes(primaryFont.id);
    if (!useMulti) return [primaryFont];
    const resolved = selectedFontIds
      .map(
        (id) =>
          visibleFonts.find((x) => x.id === id) ||
          fontCacheRef.current.get(id)
      )
      .filter((x): x is FontRecord => Boolean(x));
    return resolved.length > 0 ? resolved : [primaryFont];
  };

  /** Public fonts whose authors forbid embedding/redistribution: send users to the source. */
  const openBlockedFontSource = (font: FontRecord) => {
    const ref = font.licenseRef;
    if (!ref) return;
    notify(
      t("ref.downloadBlockedNotice", {
        name: font.displayName,
        reason: t(blockReasonKey(ref)),
      })
    );
    openExternalUrl(ref.getUrl).catch(() => {});
  };

  const handleSyncSingleFont = async (font: FontRecord) => {
    if (isPublicDownloadBlocked(font)) {
      openBlockedFontSource(font);
      return;
    }
    try {
      if (font.filePath.startsWith("cloud://")) {
        notify(t("notice.downloadingCloud", { name: font.displayName }));
        await downloadCloudFont(font.id);
        invalidateFontFaceFailure(font.id);
        await refreshLibrary();
        notify(t("notice.downloadedCloud", { name: font.displayName }));
      } else if (font.sourceType === "public") {
        return;
      } else {
        if (syncing) return;
        setSyncing(true);
        try {
          notify(t("notice.uploadingCloud", { name: font.displayName }));
          const summary = await syncFontsToCloud([font.id]);
          await refreshLibrary();
          notify(summary.message);
        } finally {
          setSyncing(false);
        }
      }
    } catch (err) {
      notify(String(err));
      setSettingsTab("cloud");
      setSettingsOpen(true);
    }
  };

  const handleSyncFontsBatch = async (targets: FontRecord[]) => {
    if (targets.length === 0) return;
    if (targets.length === 1) {
      await handleSyncSingleFont(targets[0]);
      return;
    }

    const blockedTargets = targets.filter(isPublicDownloadBlocked);
    const cloudTargets = targets.filter(
      (f) => f.filePath.startsWith("cloud://") && !isPublicDownloadBlocked(f)
    );
    if (blockedTargets.length > 0) {
      notify(t("ref.batchBlockedSkipped", { count: blockedTargets.length }));
    }
    const localTargets = targets.filter(
      (f) => !f.filePath.startsWith("cloud://") && f.sourceType !== "public"
    );

    if (cloudTargets.length > 0) {
      try {
        for (const f of cloudTargets) {
          notify(t("notice.downloadingCloud", { name: f.displayName }));
          await downloadCloudFont(f.id);
          invalidateFontFaceFailure(f.id);
        }
        await refreshLibrary();
        notify(t("notice.batchDownloadDone", { count: cloudTargets.length }));
      } catch (err) {
        notify(String(err));
        setSettingsTab("cloud");
        setSettingsOpen(true);
        return;
      }
    }

    if (localTargets.length > 0) {
      if (syncing) return;
      if (!privateCloudConfigured) {
        notify(t("notice.cloudNotConfigured"));
        setSettingsTab("cloud");
        setSettingsOpen(true);
        return;
      }
      setSyncing(true);
      try {
        const summary = await syncFontsToCloud(localTargets.map((f) => f.id));
        await refreshLibrary();
        notify(summary.message);
      } catch (err) {
        notify(String(err));
        setSettingsTab("cloud");
        setSettingsOpen(true);
      } finally {
        setSyncing(false);
      }
    }
  };

  const handleUnsyncFonts = async (fontIds: string[], deleteRemote: boolean) => {
    if (fontIds.length === 0) return;
    try {
      const summary = await unsyncFontsFromCloud(fontIds, deleteRemote);
      await refreshLibrary();
      notify(summary.message);
      if (summary.errors.length > 0) {
        console.warn("[unsync] errors", summary.errors);
      }
    } catch (err) {
      notify(String(err));
    }
  };

  const handleSyncFolderToCloud = async (folder: WatchedFolder) => {
    if (syncing) return;
    if (!privateCloudConfigured) {
      notify(t("notice.cloudNotConfigured"));
      setSettingsTab("cloud");
      setSettingsOpen(true);
      return;
    }
    setSyncing(true);
    try {
      const summary = await syncFolderToCloud(folder.id);
      await refreshLibrary();
      notify(summary.message);
    } catch (err) {
      notify(String(err));
      setSettingsTab("cloud");
      setSettingsOpen(true);
    } finally {
      setSyncing(false);
    }
  };

  const handleSyncCloud = async (includeSystem = false) => {
    setSyncing(true);
    try {
      const summary = await syncCloudLibrary(includeSystem);
      await refreshLibrary();
      notify(summary.message);
    } catch (err) {
      notify(String(err));
      setSettingsTab("cloud");
      setSettingsOpen(true);
    } finally {
      setSyncing(false);
    }
  };

  const handlePublishSlimIndex = async (draftSettings: AppSettings) => {
    setPublishingSlim(true);
    setPublishSlimResult(null);
    try {
      await persistSettings(draftSettings);
      const msg = await publishPublicSlimIndex(draftSettings);
      setPublishSlimResult(`✓ ${msg}`);
      notify(msg);
      await refreshLibrary();
    } catch (err) {
      const msg = String(err);
      setPublishSlimResult(`✗ ${msg}`);
      notify(msg);
    } finally {
      setPublishingSlim(false);
    }
  };

  const requestSyncCloud = async (includeSystem = false) => {
    if (syncing) return;
    let ready = privateCloudConfigured;
    if (!ready) {
      const fresh = await getSettings().catch(() => settings);
      ready = isPrivateCloudConfigured(fresh);
    }
    if (!ready) {
      notify(t("notice.cloudNotConfigured"));
      setSettingsTab("cloud");
      setSettingsOpen(true);
      return;
    }
    setSyncConfirmIncludeSystem(includeSystem);
    setSyncConfirmOpen(true);
  };

  const handleConfirmInstallUpdate = async () => {
    setUpdateInstalling(true);
    setUpdateError(null);
    try {
      await installPendingUpdate((prog) => setUpdateProgress(prog));
    } catch (err) {
      setUpdateError(String(err));
    } finally {
      setUpdateInstalling(false);
    }
  };

  const handleSkipUpdate = async () => {
    if (!updateInfo) return;
    await persistSettings({
      ...settings,
      skippedUpdateVersion: updateInfo.latestVersion,
    });
    setUpdateDialogOpen(false);
    notify(t("update.skippedNotice", { ver: updateInfo.latestVersion }));
  };

  const mergedFolders = useMemo(
    () => [...folders, ...browserFolders],
    [folders, browserFolders]
  );

  const visibleFonts = useMemo(() => {
    if (browserFonts.length === 0) return fonts;
    const q = searchQuery.trim().toLowerCase();
    const extra = browserFonts.filter((bf) => {
      if (
        filter.kind === "system" ||
        filter.kind === "activated" ||
        filter.kind === "cloud" ||
        filter.kind === "collection"
      ) {
        return false;
      }
      if (filter.kind === "favorite" && !bf.isFavorite) return false;
      if (filter.kind === "folder" && bf.folderId !== filter.folderId) return false;
      if (!q) return true;
      return (
        bf.displayName.toLowerCase().includes(q) ||
        bf.fileName.toLowerCase().includes(q) ||
        bf.pinyinFull.includes(q)
      );
    });
    return [...extra, ...fonts];
  }, [fonts, browserFonts, filter, searchQuery]);

  const facets = useMemo(() => computeFilterFacets(visibleFonts), [visibleFonts]);

  // Once a day: remind about purchased licenses that expired or expire within 30 days.
  const expiryRemindedRef = useRef(false);
  useEffect(() => {
    if (expiryRemindedRef.current || fonts.length === 0) return;
    expiryRemindedRef.current = true;
    const today = new Date().toISOString().slice(0, 10);
    if (window.localStorage.getItem(EXPIRY_REMINDER_KEY) === today) return;
    const families = new Set<string>();
    for (const f of fonts) {
      if (f.licenseTier === "purchased" && expiryState(f.licenseExpiresAt)) {
        families.add(getNormalizedFamilyKey(f) || f.id);
      }
    }
    if (families.size === 0) return;
    window.localStorage.setItem(EXPIRY_REMINDER_KEY, today);
    const msg = t("notice.licensesExpiring", { count: families.size });
    if (settingsRef.current.curatorMode) {
      notifyWithAction(msg, { label: t("notice.openCurator"), run: () => setCuratorOpen(true) });
    } else {
      notify(msg);
    }
  }, [fonts, notify, notifyWithAction, t]);

  const filteredFonts = useMemo(
    () => visibleFonts.filter((f) => matchesAutoFilters(f, autoFilters)),
    [visibleFonts, autoFilters]
  );

  /** Families among the shown fonts, grouped like the curator so folder counts match it. */
  const shownFamilyCount = useMemo(() => {
    const keys = new Set<string>();
    for (const f of filteredFonts) keys.add(getNormalizedFamilyKey(f) || f.id);
    return keys.size;
  }, [filteredFonts]);

  const mergedStats = useMemo<FontStats>(
    () => ({
      ...stats,
      total: stats.total + browserFonts.length,
      folderCount: stats.folderCount + browserFonts.length,
      favoriteCount:
        stats.favoriteCount + browserFonts.filter((f) => f.isFavorite).length,
    }),
    [stats, browserFonts]
  );

  const selectedFontObj = useMemo(
    () =>
      filteredFonts.find((f) => f.id === selectedFontId) ||
      visibleFonts.find((f) => f.id === selectedFontId) ||
      null,
    [filteredFonts, visibleFonts, selectedFontId]
  );

  const detailFont = useMemo(
    () =>
      visibleFonts.find((f) => f.id === detailFontId) ||
      selectedFontObj ||
      null,
    [visibleFonts, detailFontId, selectedFontObj]
  );

  useEffect(() => {
    return () => {
      if (hoverPreviewTimerRef.current !== null) {
        window.clearTimeout(hoverPreviewTimerRef.current);
      }
    };
  }, []);

  const activeHoverPreview = useMemo(() => {
    if (!hoverPreviewFont || ctxMenu) return null;
    return (
      visibleFonts.find((f) => f.id === hoverPreviewFont.id) ||
      hoverPreviewFont
    );
  }, [hoverPreviewFont, ctxMenu, visibleFonts]);

  const inspectorFont = activeHoverPreview || detailFont;
  const isHoverPreviewing = Boolean(
    activeHoverPreview && activeHoverPreview.id !== detailFont?.id
  );

  visibleFonts.forEach((f) => {
    fontCacheRef.current.set(f.id, f);
  });

  const compareFonts = useMemo(
    () =>
      compareIds
        .map((id) => visibleFonts.find((f) => f.id === id) || fontCacheRef.current.get(id))
        .filter((f): f is FontRecord => Boolean(f)),
    [compareIds, visibleFonts]
  );

  const quickPreviewFont = useMemo(
    () =>
      quickPreviewFontId
        ? visibleFonts.find((f) => f.id === quickPreviewFontId) ||
          fontCacheRef.current.get(quickPreviewFontId) ||
          null
        : null,
    [quickPreviewFontId, visibleFonts]
  );

  const anyModalOpen =
    settingsOpen ||
    apiDocsOpen ||
    fontResolveOpen ||
    folderPickerOpen ||
    updateDialogOpen ||
    compareOpen ||
    imageMatchOpen ||
    auditOpen ||
    migrationOpen ||
    Boolean(quickPreviewFontId);

  navStateRef.current = {
    filteredFonts,
    selectedFontId,
    selectedFontObj,
    hoveredFont,
    quickPreviewOpen: Boolean(quickPreviewFontId),
    applyFont: handleApplyFont,
    modalOpen: anyModalOpen,
    anyOverlayOpen:
      anyModalOpen ||
      curatorOpen ||
      aiDialogOpen ||
      feedbackOpen ||
      syncConfirmOpen ||
      Boolean(renameFont) ||
      Boolean(curateFolder) ||
      Boolean(remarkFolder) ||
      Boolean(ctxMenu),
  };

  const copyTextWithNotice = useCallback(
    async (label: string, text: string) => {
      try {
        await navigator.clipboard.writeText(text);
        notify(t("common.copied", { label }));
      } catch {
        // ignore clipboard failure
      }
    },
    [notify, t]
  );

  /** Web search for a font: a small in-app window, or the browser with Ctrl/⌘ held. */
  const { searchEngine, searchUrlTemplate, searchHoverOverview } = settings;
  const openWebSearchQuery = useCallback(
    (query: string, e?: { ctrlKey: boolean; metaKey: boolean }) => {
      dismissSearchOverviewNow();
      const url = buildSearchUrl({ searchEngine, searchUrlTemplate }, query);
      const open =
        e && (e.ctrlKey || e.metaKey)
          ? openExternalUrl(url)
          : openSearchWindow(url, t("search.windowTitle", { query }), {
              mobile: t("search.modeMobile"),
              desktop: t("search.modeDesktop"),
              openInBrowser: t("search.openInBrowser"),
              close: t("search.close"),
            });
      open.catch((err) => notify(String(err)));
    },
    [searchEngine, searchUrlTemplate, notify, t]
  );
  const handleWebSearch = useCallback(
    (font: FontRecord, kind: FontSearchKind, e?: { ctrlKey: boolean; metaKey: boolean }) => {
      const query = buildFontSearchQuery(font, kind, locale);
      openWebSearchQuery(query, e);
    },
    [locale, openWebSearchQuery]
  );
  const handleWebSearchRawName = useCallback(
    (fontName: string, e?: { ctrlKey: boolean; metaKey: boolean }) => {
      const clean = fontName.trim();
      if (!clean) return;
      const query = locale.startsWith("en") ? `"${clean}" font` : `${clean} 字体`;
      openWebSearchQuery(query, e);
    },
    [locale, openWebSearchQuery]
  );
  const handleWebSearchFontName = useCallback(
    (font: FontRecord, e: React.MouseEvent) => handleWebSearch(font, "name", e),
    [handleWebSearch]
  );
  const handleHoverSearchFont = useCallback(
    (font: FontRecord, kind: FontSearchKind, rect: DOMRect) => {
      if (!searchHoverOverview) return;
      const query = buildFontSearchQuery(font, kind, locale);
      const url = buildSearchUrl({ searchEngine, searchUrlTemplate }, query);
      scheduleSearchOverview({
        url,
        query,
        rect,
        onOpenWindow: () => openWebSearchQuery(query),
      });
    },
    [searchHoverOverview, locale, searchEngine, searchUrlTemplate, openWebSearchQuery]
  );
  const handleHoverSearchFontName = useCallback(
    (font: FontRecord, rect: DOMRect) => handleHoverSearchFont(font, "name", rect),
    [handleHoverSearchFont]
  );
  const handleHoverSearchLicense = useCallback(
    (font: FontRecord, rect: DOMRect) => handleHoverSearchFont(font, "license", rect),
    [handleHoverSearchFont]
  );
  const handleHoverSearchRawName = useCallback(
    (fontName: string, rect: DOMRect) => {
      if (!searchHoverOverview) return;
      const clean = fontName.trim();
      if (!clean) return;
      const query = locale.startsWith("en") ? `"${clean}" font` : `${clean} 字体`;
      const url = buildSearchUrl({ searchEngine, searchUrlTemplate }, query);
      scheduleSearchOverview({
        url,
        query,
        rect,
        onOpenWindow: () => openWebSearchQuery(query),
      });
    },
    [searchHoverOverview, locale, searchEngine, searchUrlTemplate, openWebSearchQuery]
  );

  const handleWebDragOver = (e: React.DragEvent<HTMLDivElement>) => {
    if (isTauriRuntime()) return;
    if (Array.from(e.dataTransfer.types || []).includes("Files")) {
      e.preventDefault();
      e.dataTransfer.dropEffect = "copy";
      setExternalDropTarget(folderDropTargetAt(e.clientX, e.clientY));
      if (!dragHovering) {
        setDragHoverKind("mixed");
        setDragHoverDocName(null);
        setDragHovering(true);
      }
    }
  };

  const handleWebDragLeave = (e: React.DragEvent<HTMLDivElement>) => {
    if (isTauriRuntime()) return;
    if (e.currentTarget === e.target || !e.currentTarget.contains(e.relatedTarget as Node)) {
      setDragHovering(false);
      setExternalDropTarget(null);
    }
  };

  const handleWebDrop = async (e: React.DragEvent<HTMLDivElement>) => {
    if (isTauriRuntime()) return;
    e.preventDefault();
    const hitFolder = folderDropTargetAt(e.clientX, e.clientY);
    setDragHovering(false);
    setExternalDropTarget(null);
    try {
      const rawFiles = Array.from(e.dataTransfer.files || []);
      const imgFiles = rawFiles.filter(
        (f) => f.type.startsWith("image/") || IMAGE_EXT_RE.test(f.name)
      );
      if (imgFiles.length > 0 && rawFiles.every((f) => f.type.startsWith("image/") || IMAGE_EXT_RE.test(f.name))) {
        const reader = new FileReader();
        reader.onload = () => {
          if (typeof reader.result === "string") {
            setPendingMatchImageSrc(reader.result);
            setImageMatchOpen(true);
          }
        };
        reader.readAsDataURL(imgFiles[0]);
        return;
      }
      const docFiles = rawFiles.filter((f) => DOC_EXT_RE.test(f.name));
      if (docFiles.length > 0) {
        const extractedDocs: Array<{
          fileName: string;
          path?: string | null;
          fontNames: string[];
          fontUsages?: Record<string, FontUsageRef[]>;
          fontUsageCounts?: Record<string, number>;
        }> = [];
        for (const docFile of docFiles) {
          try {
            const docRes = await extractDocumentFontsFromFile(docFile);
            extractedDocs.push({
              fileName: docRes.fileName,
              path: null,
              fontNames: docRes.fontNames,
              fontUsages: docRes.fontUsages,
              fontUsageCounts: docRes.fontUsageCounts,
            });
          } catch (err) {
            notify(String(err));
          }
        }
        if (extractedDocs.length > 0) {
          const mergedNames = mergeUniqueFontNames(
            extractedDocs.map((d) => d.fontNames)
          );
          setResolveInitialDocs(extractedDocs);
          setResolveInitialNames(mergedNames);
          setResolveDocName(extractedDocs[0].fileName);
          setResolveDocPath(null);
          setFontResolveOpen(true);
          if (extractedDocs.length === 1) {
            notify(
              mergedNames.length > 0
                ? t("resolve.docExtracted", {
                    name: extractedDocs[0].fileName,
                    count: mergedNames.length,
                  })
                : t("resolve.docEmpty", { name: extractedDocs[0].fileName })
            );
          } else {
            notify(
              mergedNames.length > 0
                ? t("resolve.docMultiExtracted", {
                    files: extractedDocs.length,
                    count: mergedNames.length,
                  })
                : t("resolve.docMultiEmpty", { files: extractedDocs.length })
            );
          }
        }
        if (docFiles.length === rawFiles.length) return;
      }

      const files = await collectDroppedFontFiles(e.dataTransfer);
      if (files.length === 0) {
        if (docFiles.length === 0) {
          notify(t("notice.noFontFilesDropped"));
        }
        return;
      }
      let folderTarget: FolderDropTarget | null = hitFolder;
      if (
        !folderTarget &&
        filter.kind === "folder" &&
        !filter.folderId.startsWith("browser:")
      ) {
        const activeFolder = folders.find((f) => f.id === filter.folderId);
        if (activeFolder) {
          folderTarget = {
            folderId: activeFolder.id,
            targetDir: filter.subfolderPath || activeFolder.path,
            folderName: filter.label,
          };
        }
      }
      let imported = 0;
      let lastFileName = "";
      for (const file of files) {
        try {
          const res = await importFontFileToBridge(
            file,
            folderTarget
              ? { folderId: folderTarget.folderId, targetDir: folderTarget.targetDir }
              : undefined
          );
          lastFileName = res.font.fileName;
          imported++;
        } catch (err) {
          notify(String(err));
        }
      }
      if (imported > 0) {
        await refreshLibrary();
        if (folderTarget) {
          notify(
            imported === 1 && lastFileName
              ? t("notice.copiedSingleToFolder", {
                  name: lastFileName,
                  folder: folderTarget.folderName,
                })
              : t("notice.copiedManyToFolder", {
                  count: imported,
                  folder: folderTarget.folderName,
                })
          );
        } else {
          notify(t("notice.importedWebFiles", { count: imported }));
        }
      }
    } catch (err) {
      notify(String(err));
    }
  };

  return (
    <div
      className="flex h-screen w-screen flex-col overflow-hidden bg-surface text-foreground"
      onDragOver={handleWebDragOver}
      onDragLeave={handleWebDragLeave}
      onDrop={handleWebDrop}
    >
      <TitleBar
        theme={settings.theme}
        onCycleTheme={cycleTheme}
        miniMode={miniMode}
        onToggleMiniMode={handleToggleMiniMode}
        isMaximized={isMaximized}
        scanning={scanning}
        syncing={syncing}
        showCloudSync={privateCloudConfigured}
        onRescan={handleRescanAll}
        onSyncCloud={() => requestSyncCloud(false)}
        onOpenSettings={() => {
          setSettingsTab("appearance");
          setSettingsOpen(true);
        }}
        targetApp={targetApp}
        targetMode={settings.targetMode}
        onTargetModeChange={(mode) =>
          persistSettings({ ...settings, targetMode: mode })
        }
        clickToApply={settings.clickToApply}
        onToggleClickToApply={() =>
          persistSettings({
            ...settings,
            clickToApply: !settings.clickToApply,
          })
        }
        showSearch={!miniMode && !curatorOpen}
        searchQuery={searchQuery}
        onSearchChange={setSearchQuery}
        searchInputRef={searchInputRef}
        onOpenImageMatch={() => setImageMatchOpen(true)}
        sidebarWidth={miniMode ? undefined : sidebarMeasuredWidth}
        sidebarCollapsed={leftCollapsed}
      />

      <div ref={workspaceRowRef} className="flex flex-1 overflow-hidden">
        {!miniMode && (
          <>
            <Sidebar
              width={leftWidth}
              collapsed={leftCollapsed}
              onToggleCollapse={handleToggleLeftCollapsed}
              asideRef={sidebarRef}
              filter={filter}
              onSelectFilter={handleSelectSidebarFilter}
              stats={mergedStats}
              folders={mergedFolders}
              collections={collections}
              onAddFolder={handleAddFolder}
              onRescanFolder={handleRescanFolder}
              onRemoveFolder={handleRemoveFolder}
              onHoverFolder={setHoveredFolder}
              onContextMenuFolder={(folder, e, subfolder) => {
                setCtxMenu(null);
                setFolderCtxMenu({ folder, subfolder, x: e.clientX, y: e.clientY });
              }}
              excludeSubfolderCountIds={excludeSubfolderCountIds}
              externalDropTargetPath={externalDropTarget?.targetDir ?? null}
              externalFontDragActive={dragHovering && dragHoverKind !== "doc"}
              onCreateCollection={handleCreateCollection}
              onUpdateCollection={handleUpdateCollection}
              onTogglePinCollection={handleTogglePinCollection}
              onReorderCollections={handleReorderCollections}
              onDeleteCollection={handleDeleteCollection}
              onExportCollection={handleExportCollection}
              onBatchActivateCollection={
                isTauriRuntime() ? handleBatchActivateCollection : undefined
              }
              onOpenFontResolve={() => {
                setResolveInitialDocs([]);
                setResolveInitialNames([]);
                setResolveDocName(null);
                setResolveDocPath(null);
                setFontResolveOpen(true);
              }}
              onOpenAudit={() => setAuditOpen(true)}
              onOpenSettings={() => {
                setSettingsTab("appearance");
                setSettingsOpen(true);
              }}
              onOpenFontMigration={
                isTauriRuntime() && isWindowsPlatform()
                  ? () => setMigrationOpen(true)
                  : undefined
              }
              onOpenCuratorWorkbench={() => setCuratorOpen(true)}
              curatorActive={curatorOpen}
              onSyncCloud={() => requestSyncCloud(false)}
              syncing={syncing}
              showCloudSync={privateCloudConfigured}
              showCuratorWorkbench={
                privateCloudConfigured || Boolean(settings.curatorMode)
              }
            />
            {!leftCollapsed && (
              <div
                role="separator"
                aria-orientation="vertical"
                data-resize-handle="left"
                onMouseDown={(e) => {
                  e.preventDefault();
                  setResizingSide("left");
                }}
                onDoubleClick={() => {
                  leftWidthRef.current = null;
                  setLeftWidth(null);
                  if (typeof window !== "undefined") {
                    window.localStorage.removeItem(LEFT_WIDTH_KEY);
                  }
                }}
                className="group relative z-20 -ml-[3px] -mr-[3px] w-[6px] shrink-0 cursor-col-resize select-none"
              >
                <div
                  className={`mx-auto h-full w-[2px] transition-colors ${
                    resizingSide === "left"
                      ? "bg-primary"
                      : "bg-transparent group-hover:bg-primary/60"
                  }`}
                />
              </div>
            )}
          </>
        )}

        <main
          className={`relative flex min-w-0 flex-1 flex-col overflow-hidden bg-background ${
            !miniMode ? "rounded-tl-xl" : ""
          } ${!miniMode && !curatorOpen && rightPanelOpen ? "rounded-tr-xl" : ""}`}
        >
          {curatorMounted && (
            <Suspense fallback={null}>
              <CuratorWorkbenchDialog
                open={curatorOpen}
                onOpenChange={setCuratorOpen}
                fonts={curatorFonts}
                folders={mergedFolders}
                initialFolderFilter={
                  filter.kind === "folder" && !filter.folderId.startsWith("browser:")
                    ? filter.subfolderPath
                      ? `sub:${filter.subfolderPath}`
                      : filter.folderId
                    : filter.kind === "system"
                      ? "system"
                      : filter.kind === "all"
                        ? "all"
                        : lastCuratorFolderScopeRef.current
                }
                settings={settings}
                apiBaseUrl={apiInfo?.baseUrl || null}
                publishingFull={publishingSlim}
                syncing={syncing}
                onSyncFonts={(targets) => handleSyncFontsBatch(targets)}
                onUnsyncFonts={handleUnsyncFonts}
                onCurate={handleBatchCurate}
                onAiCheckFonts={openAiCheckForFonts}
                onWebSearch={handleWebSearch}
                onHoverSearchLicense={
                  searchHoverOverview ? handleHoverSearchLicense : undefined
                }
                onPublishFullCatalog={() => handlePublishSlimIndex(settings)}
              />
            </Suspense>
          )}
          {!curatorOpen && (
            <>
              <FontToolbar
            searchQuery={searchQuery}
            onSearchChange={setSearchQuery}
            searchInputRef={searchInputRef}
            previewText={settings.previewText}
            onPreviewTextChange={(text) =>
              persistSettings({ ...settings, previewText: text })
            }
            previewSize={settings.previewSize}
            onPreviewSizeChange={(sz) =>
              persistSettings({ ...settings, previewSize: sz })
            }
            viewMode={settings.viewMode}
            onViewModeChange={(mode) =>
              persistSettings({ ...settings, viewMode: mode })
            }
            magnifierMode={magnifierMode}
            onToggleMagnifier={() => setMagnifierMode((v) => !v)}
            rightPanelOpen={rightPanelOpen}
            onToggleRightPanel={() => setRightPanelVisible((v) => !v)}
            groupByFamily={groupByFamily}
            onToggleGroupByFamily={() =>
              setGroupByFamily((prev) => {
                const next = !prev;
                if (typeof window !== "undefined") {
                  window.localStorage.setItem("shibafont_group_by_family", next ? "1" : "0");
                }
                return next;
              })
            }
            compareCount={compareIds.length}
            onOpenCompare={() => setCompareOpen(true)}
            onExpandAllFamilies={() =>
              setFamilyExpandCmd((prev) => ({ expand: true, seq: (prev?.seq ?? 0) + 1 }))
            }
            onCollapseAllFamilies={() =>
              setFamilyExpandCmd((prev) => ({ expand: false, seq: (prev?.seq ?? 0) + 1 }))
            }
            onOpenImageMatch={() => setImageMatchOpen(true)}
            filterMenuOpen={filterDropdownOpen}
            filterBar={
              <FontFilterBar
                filters={autoFilters}
                facets={facets}
                shownCount={filteredFonts.length}
                totalCount={visibleFonts.length}
                sortMode={sortMode}
                onSortModeChange={setSortMode}
                onChange={setAutoFilters}
                onReset={() => setAutoFilters(DEFAULT_AUTO_FILTERS)}
                onDropdownOpenChange={setFilterDropdownOpen}
              />
            }
            miniMode={miniMode}
            scrollHidden={toolbarHidden}
          />

          <div className="flex flex-1 flex-col overflow-hidden">
            <div className="flex-1 overflow-hidden" data-font-list-area>
              <FontList
                onWebSearchFont={handleWebSearchFontName}
                onHoverSearchFont={
                  searchHoverOverview ? handleHoverSearchFontName : undefined
                }
                toolbarHidden={toolbarHidden}
                onToolbarHiddenChange={setToolbarHidden}
                fonts={filteredFonts}
                folders={mergedFolders}
                viewMode={settings.viewMode}
                miniMode={miniMode}
                groupByFamily={groupByFamily}
                familyExpandCmd={familyExpandCmd}
                previewText={settings.previewText}
                previewSize={settings.previewSize}
                searchQuery={searchQuery}
                apiBaseUrl={apiInfo?.baseUrl || null}
                selectedFontId={selectedFontId}
                selectedFontIds={selectedFontIds}
                clickToApply={settings.clickToApply}
                applyingState={
                  applyStatus && applyStatus.stage !== "error"
                    ? { fontId: applyStatus.fontId, stage: applyStatus.stage }
                    : null
                }
                magnifierMode={loupeActive}
                canUploadPrivate={privateCloudConfigured}
                targetApp={targetApp}
                targetMode={settings.targetMode}
                onSelectFont={(f) => {
                  if (hoverPreviewTimerRef.current !== null) {
                    window.clearTimeout(hoverPreviewTimerRef.current);
                    hoverPreviewTimerRef.current = null;
                  }
                  setHoverPreviewFont(null);
                  setSelectedFontId(f.id);
                  setDetailFontId(f.id);
                }}
                onSelectFonts={(ids, primary) => {
                  setSelectedFontIds(ids);
                  setSelectedFontId(primary);
                  if (primary) setDetailFontId(primary);
                }}
                onAiCheckCopyright={openAiCheckForFonts}
                onBatchSetLicense={(list, tier) => {
                  void handleBatchSetLicense(list, tier);
                }}
                onSyncSelectedFonts={(list) => {
                  void handleSyncFontsBatch(list);
                }}
                onOpenDetail={(f) => {
                  if (hoverPreviewTimerRef.current !== null) {
                    window.clearTimeout(hoverPreviewTimerRef.current);
                    hoverPreviewTimerRef.current = null;
                  }
                  setHoverPreviewFont(null);
                  setSelectedFontId(f.id);
                  setDetailFontId(f.id);
                  setRightPanelVisible(true);
                }}
                onApplyFont={handleApplyFont}
                onCopyFontName={(_font, name) => copyTextWithNotice(name, name)}
                onToggleActivate={handleToggleActivate}
                onToggleFavorite={handleToggleFavorite}
                onSyncSingleFont={handleSyncSingleFont}
                compareIds={compareIds}
                onToggleCompare={handleToggleCompare}
                onHoverFont={(font, pointer) => {
                  setHoveredFont(font);
                  setLoupePointer(pointer || null);
                  if (hoverPreviewTimerRef.current !== null) {
                    window.clearTimeout(hoverPreviewTimerRef.current);
                    hoverPreviewTimerRef.current = null;
                  }
                  if (font) {
                    hoverPreviewTimerRef.current = window.setTimeout(() => {
                      setHoverPreviewFont(font);
                      hoverPreviewTimerRef.current = null;
                    }, 90);
                  } else {
                    hoverPreviewTimerRef.current = window.setTimeout(() => {
                      setHoverPreviewFont(null);
                      hoverPreviewTimerRef.current = null;
                    }, 140);
                  }
                }}
                onContextMenuFont={(font, e) => {
                  e.preventDefault();
                  if (!(selectedFontIds.length > 1 && selectedFontIds.includes(font.id))) {
                    setSelectedFontIds([font.id]);
                  }
                  setSelectedFontId(font.id);
                  setDetailFontId(font.id);
                  setCtxMenu({ font, x: e.clientX, y: e.clientY });
                }}
                onAddFontsToCollection={handleAddFontsToCollection}
                onCopyFontsToFolder={handleCopyFontsToFolder}
                activeFilterCount={
                  (autoFilters.license !== "all" ? 1 : 0) +
                  (autoFilters.systemOs !== "all" ? 1 : 0) +
                  (autoFilters.script !== "all" ? 1 : 0) +
                  (autoFilters.style !== "all" ? 1 : 0) +
                  (autoFilters.shape !== "all" ? 1 : 0) +
                  (autoFilters.brand !== "all" ? 1 : 0) +
                  (autoFilters.cloud !== "all" ? 1 : 0) +
                  (autoFilters.format !== "all" ? 1 : 0)
                }
                onResetFilters={() => setAutoFilters(DEFAULT_AUTO_FILTERS)}
              />
            </div>
          </div>

          {dragHovering && dragHoverKind !== "doc" && dragHoverKind !== "image" && (
            <div className="pointer-events-none absolute inset-0 z-40 flex items-center justify-center bg-background/72 backdrop-blur-[2px]">
              <div className="flex flex-col items-center gap-2.5 rounded-2xl border-2 border-dashed border-primary/80 bg-card/95 px-9 py-7 text-center shadow-popover-soft">
                <div className="flex h-11 w-11 items-center justify-center rounded-xl bg-primary/15 text-primary">
                  {externalDropTarget ||
                  dragHoverKind === "folder" ||
                  (dragHoverKind !== "mixed" &&
                    filter.kind === "folder" &&
                    !filter.folderId.startsWith("browser:")) ? (
                    <Folder className="h-5 w-5" />
                  ) : (
                    <Upload className="h-5 w-5" />
                  )}
                </div>
                <div className="text-sm font-semibold text-foreground">
                  {externalDropTarget
                    ? t("drop.folderTargetTitle", { name: externalDropTarget.folderName })
                    : dragHoverKind === "folder"
                      ? t("drop.folderAddTitle")
                      : filter.kind === "folder" && !filter.folderId.startsWith("browser:")
                        ? t("drop.folderTargetTitle", { name: filter.label })
                        : dragHoverKind === "font"
                          ? t("drop.fontTitle")
                          : t("drop.title")}
                </div>
                <div className="max-w-sm text-xs text-muted-foreground">
                  {externalDropTarget
                    ? t("drop.folderTargetDesc")
                    : dragHoverKind === "folder"
                      ? t("drop.folderAddDesc")
                      : filter.kind === "folder" && !filter.folderId.startsWith("browser:")
                        ? t("drop.folderTargetDesc")
                        : t("drop.desc")}
                </div>
                {!externalDropTarget &&
                  !(filter.kind === "folder" && !filter.folderId.startsWith("browser:")) &&
                  dragHoverKind === "mixed" && (
                    <div className="flex items-center gap-2 pt-0.5 text-[12px]">
                      <span className="inline-flex items-center gap-1 rounded-full bg-surface px-2.5 py-0.5 text-muted-foreground">
                        <Upload className="h-3 w-3" />
                        <span>{t("drop.badgeImport")}</span>
                      </span>
                      <span className="inline-flex items-center gap-1 rounded-full bg-primary/10 px-2.5 py-0.5 font-medium text-primary">
                        <Wand2 className="h-3 w-3" />
                        <span>{t("drop.badgeMatch")}</span>
                      </span>
                    </div>
                  )}
              </div>
            </div>
          )}
            </>
          )}
        </main>

        {!miniMode && !curatorOpen && rightPanelOpen && (
          <>
            <div
              role="separator"
              aria-orientation="vertical"
              data-resize-handle="right"
              onMouseDown={(e) => {
                e.preventDefault();
                setResizingSide("right");
              }}
              onDoubleClick={() => {
                rightWidthRef.current = RIGHT_DEFAULT;
                setRightWidth(RIGHT_DEFAULT);
                window.localStorage.setItem(RIGHT_WIDTH_KEY, String(RIGHT_DEFAULT));
              }}
              className="group relative z-20 -ml-[3px] -mr-[3px] w-[6px] shrink-0 cursor-col-resize select-none"
            >
              <div
                className={`mx-auto h-full w-[2px] transition-colors ${
                  resizingSide === "right"
                    ? "bg-primary"
                    : "bg-transparent group-hover:bg-primary/60"
                }`}
              />
            </div>
            <FontDetailDrawer
              width={rightWidth}
              font={inspectorFont}
              isHoverPreview={isHoverPreviewing}
              previewText={settings.previewText}
              collections={collections}
              apiBaseUrl={apiInfo?.baseUrl || null}
              activeTab={inspectorTab}
              onChangeTab={setInspectorTab}
              onCollapse={() => setRightPanelVisible(false)}
              onApply={handleApplyFont}
              targetApp={targetApp}
              targetMode={settings.targetMode}
              onToggleActivate={handleToggleActivate}
              onToggleFavorite={handleToggleFavorite}
              onUpdateTags={handleUpdateTags}
              onToggleCollection={handleToggleCollection}
              onUpdateLicense={handleUpdateLicense}
              onCurateFonts={async (req) => {
                await handleBatchCurate(req);
              }}
              curatorMode={Boolean(settings.curatorMode)}
              onQuickFilter={handleQuickFilterFromDetail}
              onSyncSingleFont={handleSyncSingleFont}
              canUploadPrivate={privateCloudConfigured}
              onNotify={notify}
            />
          </>
        )}
      </div>

      <FeedbackDialog open={feedbackOpen} onOpenChange={setFeedbackOpen} onNotify={notify} />

      {(() => {
        const liveCtxFont = ctxMenu
          ? visibleFonts.find((f) => f.id === ctxMenu.font.id) ||
            fontCacheRef.current.get(ctxMenu.font.id) ||
            ctxMenu.font
          : null;
        const liveCtxTargets = liveCtxFont ? resolveContextTargets(liveCtxFont) : [];
        return (
      <FontContextMenu
        font={liveCtxFont}
        position={ctxMenu ? { x: ctxMenu.x, y: ctxMenu.y } : null}
        onClose={() => setCtxMenu(null)}
        onApply={handleApplyFont}
        targetApp={targetApp}
        targetMode={settings.targetMode}
        onRevealFolder={(f) => {
          revealInExplorer(f.filePath).catch((err) => notify(String(err)));
        }}
        onCopyFontFiles={(f) => {
          const targets = resolveContextTargets(f);
          const localPaths = targets
            .map((item) => item.filePath)
            .filter(
              (p) =>
                Boolean(p) &&
                !p.startsWith("cloud://") &&
                !p.startsWith("public://") &&
                !p.startsWith("blob:")
            );
          if (localPaths.length === 0) {
            notify(t("notice.noFontFilesDropped"));
            return;
          }
          copyFontFilesToClipboard(localPaths)
            .then((count) => {
              notify(
                count > 1
                  ? t("notice.copiedFontFilesMulti", { count })
                  : t("notice.copiedFontFile")
              );
            })
            .catch((err) => notify(String(err)));
        }}
        onToggleActivate={handleToggleActivate}
        onToggleFavorite={handleToggleFavorite}
        collections={collections}
        targetFonts={liveCtxTargets}
        onSetFontsCollection={handleSetFontsCollection}
        onCreateCollectionWithFonts={handleCreateCollectionWithFonts}
        onQuickSetLicense={handleQuickSetLicense}
        selectedCount={liveCtxTargets.length || 1}
        onAiCheckCopyright={(f) => {
          openAiCheckForFonts(resolveContextTargets(f));
        }}
        onRenameFile={(f) => setRenameFont(f)}
        isCompared={liveCtxFont ? compareIds.includes(liveCtxFont.id) : false}
        onToggleCompare={(f) => handleToggleCompare(f.id)}
        onOpenLoupe={(f) => {
          setSelectedFontId(f.id);
          setDetailFontId(f.id);
          setInspectorTab("overview");
          setRightPanelVisible(true);
        }}
        onInspectInternals={(f) => {
          setSelectedFontId(f.id);
          setDetailFontId(f.id);
          setInspectorTab("internals");
          setRightPanelVisible(true);
        }}
        onSyncFont={(f) => {
          void handleSyncFontsBatch(resolveContextTargets(f));
        }}
        canUploadPrivate={privateCloudConfigured}
        onCopyText={copyTextWithNotice}
        searchEngineLabel={t(resolveSearchEngine(settings).labelKey)}
        onWebSearch={handleWebSearch}
      />
        );
      })()}

      <FontLoupeOverlay
        visible={loupeActive && !quickPreviewFont}
        font={hoveredFont}
        pointer={loupePointer}
        previewText={settings.previewText}
        baseSize={settings.previewSize}
        zoom={magnifierZoom}
      />

      <FontQuickPreviewModal
        font={quickPreviewFont}
        fonts={filteredFonts}
        onSelectPreviewFont={(f) => setQuickPreviewFontId(f.id)}
        onClose={() => setQuickPreviewFontId(null)}
        previewText={settings.previewText}
        apiBaseUrl={apiInfo?.baseUrl || null}
        collections={collections}
        onApply={handleApplyFont}
        targetApp={targetApp}
        targetMode={settings.targetMode}
        onToggleActivate={handleToggleActivate}
        onToggleFavorite={handleToggleFavorite}
        onOpenDetail={(f) => {
          setSelectedFontId(f.id);
          setDetailFontId(f.id);
          setRightPanelVisible(true);
        }}
        onCopyText={copyTextWithNotice}
        onNotify={notify}
      />

      <SearchOverviewPopover />

      <FontDragGhost collections={collections} />

      {dragHovering && dragHoverKind === "image" && (
        <div className="pointer-events-none fixed inset-0 z-[100] flex items-center justify-center bg-background/80 backdrop-blur-sm">
          <div className="flex flex-col items-center gap-2.5 rounded-2xl border-2 border-dashed border-primary/80 bg-card/95 px-9 py-7 text-center shadow-popover-soft">
            <div className="flex h-11 w-11 items-center justify-center rounded-xl bg-primary/15 text-primary">
              <ScanSearch className="h-5 w-5" />
            </div>
            <div className="text-sm font-semibold text-foreground">
              {t("drop.imageTitle")}
            </div>
            {dragHoverDocName && (
              <span className="max-w-xs truncate rounded-full bg-primary/10 px-2.5 py-0.5 font-mono text-[12px] font-medium text-primary">
                {dragHoverDocName}
              </span>
            )}
            <div className="max-w-sm text-xs text-muted-foreground">
              {t("drop.imageDesc")}
            </div>
          </div>
        </div>
      )}

      {dragHovering && dragHoverKind === "doc" && (
        <div className="pointer-events-none fixed inset-0 z-[100] flex items-center justify-center bg-background/80 backdrop-blur-sm">
          <div className="flex flex-col items-center gap-2.5 rounded-2xl border-2 border-dashed border-primary/80 bg-card/95 px-9 py-7 text-center shadow-popover-soft">
            <div className="flex h-11 w-11 items-center justify-center rounded-xl bg-primary/15 text-primary">
              <Wand2 className="h-5 w-5" />
            </div>
            <div className="text-sm font-semibold text-foreground">
              {t("drop.matchTitle")}
            </div>
            {dragHoverDocName && (
              <span className="max-w-xs truncate rounded-full bg-primary/10 px-2.5 py-0.5 font-mono text-[12px] font-medium text-primary">
                {dragHoverDocName}
              </span>
            )}
            <div className="max-w-sm text-xs text-muted-foreground">
              {t("drop.matchDesc")}
            </div>
          </div>
        </div>
      )}

      {/* Unified Bottom Status Bar */}
      <footer className="flex h-7 shrink-0 items-center justify-between gap-3 bg-surface px-3.5 text-[12px] text-muted-foreground tabular-nums select-none">
        <div className="flex min-w-0 flex-1 items-center gap-2 overflow-hidden">
          {applyStatus ? (
            <div className="flex min-w-0 flex-1 items-center gap-2 overflow-hidden">
              {applyStatus.stage === "done" ? (
                <>
                  <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-emerald-500" />
                  <span
                    className="truncate font-medium text-emerald-600 dark:text-emerald-400"
                    title={applyStatus.detail || applyStatus.fontName}
                  >
                    {applyStatus.detail || `${t("apply.stageDone")} · ${applyStatus.fontName}`}
                  </span>
                </>
              ) : applyStatus.stage === "error" ? (
                <>
                  <AlertCircle className="h-3.5 w-3.5 shrink-0 text-amber-500" />
                  <span
                    className="truncate font-medium text-amber-600 dark:text-amber-400"
                    title={applyStatus.detail || t("apply.stageError")}
                  >
                    {applyStatus.detail || t("apply.stageError")}
                  </span>
                </>
              ) : (
                <>
                  <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-primary" />
                  <span className="shrink-0 font-medium text-primary">
                    {applyStatus.stage === "downloading"
                      ? t("apply.stageDownloading")
                      : applyStatus.stage === "activating"
                        ? t("apply.stageActivating")
                        : applyStatus.targetApp && TARGET_APP_LABELS[applyStatus.targetApp]
                          ? t("apply.stageApplyingTo", {
                              target: TARGET_APP_LABELS[applyStatus.targetApp],
                            })
                          : t("apply.stageApplying")}
                  </span>
                  <span className="shrink-0 opacity-45">·</span>
                  <span className="truncate text-foreground/85" title={applyStatus.fontName}>
                    {applyStatus.fontName}
                  </span>
                  <span className="hidden md:inline-flex shrink-0 items-center gap-1 rounded bg-muted/60 px-1.5 py-px text-[10.5px] text-muted-foreground/75">
                    <span
                      className={
                        applyStatus.stage === "activating" || applyStatus.stage === "downloading"
                          ? "font-medium text-primary"
                          : "text-foreground/60"
                      }
                    >
                      {t("apply.stepActivate")}
                    </span>
                    <span className="opacity-40">→</span>
                    <span
                      className={
                        applyStatus.stage === "applying"
                          ? "font-medium text-primary"
                          : "opacity-55"
                      }
                    >
                      {t("apply.stepApply")}
                    </span>
                    <span className="opacity-40">→</span>
                    <span className="opacity-55">{t("apply.stepDone")}</span>
                  </span>
                </>
              )}
            </div>
          ) : statusNotice ? (
            <>
              <span className="truncate font-medium text-primary" title={statusNotice}>
                {statusNotice}
              </span>
              {statusAction && (
                <button
                  type="button"
                  onClick={() => {
                    statusAction.run();
                    setStatusAction(null);
                  }}
                  className="shrink-0 rounded px-1.5 py-px font-medium text-primary underline-offset-2 hover:bg-primary/10 hover:underline"
                >
                  {statusAction.label}
                </button>
              )}
            </>
          ) : hoveredFolder ? (
            <>
              <span
                title={hoveredFolder.path}
                className="truncate font-mono text-foreground/85"
              >
                {hoveredFolder.path}
              </span>
              <span className="hidden sm:inline shrink-0 opacity-45">·</span>
              <span className="hidden sm:inline shrink-0">
                {t("settings.fontsUnit", { count: hoveredFolder.fontCount })}
              </span>
            </>
          ) : hoveredFont ? (
            <>
              <span
                title={hoveredFont.filePath}
                className="truncate font-mono text-foreground/85"
              >
                {hoveredFont.filePath}
              </span>
              <span className="hidden sm:inline shrink-0 opacity-45">·</span>
              <span className="hidden sm:inline shrink-0 font-mono uppercase">
                {hoveredFont.fileExt}
              </span>
              {hoveredFont.fileSize > 0 && (
                <>
                  <span className="shrink-0 opacity-45">·</span>
                  <span className="shrink-0 font-mono">
                    {formatBytes(hoveredFont.fileSize)}
                  </span>
                </>
              )}
              <span className="hidden sm:inline shrink-0 opacity-45">·</span>
              <span className="hidden sm:inline shrink-0 font-mono">
                W{hoveredFont.weightClass}
              </span>
            </>
          ) : (
            <>
              <span className="truncate">
                {t("status.summary", {
                  shown: filteredFonts.length,
                  total: mergedStats.total,
                })}
              </span>
              <span className="shrink-0 opacity-45">·</span>
              <span className="shrink-0" title={t("status.familiesHint", { count: shownFamilyCount })}>
                {t("status.families", { count: shownFamilyCount })}
              </span>
              {!miniMode && (
                <>
                  <span className="hidden sm:inline shrink-0 opacity-45">·</span>
                  <span className="hidden sm:inline truncate">
                    {t("status.activatedSynced", {
                      activated: mergedStats.activatedCount,
                      synced: mergedStats.syncedCount,
                    })}
                  </span>
                </>
              )}
            </>
          )}
        </div>

        <div className="flex shrink-0 items-center gap-3">
          {taskProgress && !(settingsOpen && taskProgress.kind === "publish_index") && (
            <TaskProgressBar
              variant="compact"
              progress={taskProgress}
              cancelling={cancellingTask}
              onCancel={handleCancelTask}
            />
          )}

          {!miniMode && (
            <button
              type="button"
              onClick={() => setFeedbackOpen(true)}
              title={t("feedback.statusTooltip")}
              className="flex items-center gap-1 text-[12px] text-muted-foreground transition hover:text-foreground"
            >
              <MessageSquare className="h-3 w-3" />
              <span>{t("feedback.status")}</span>
            </button>
          )}

          <button
            type="button"
            onClick={() => {
              if (updateInfo?.hasUpdate) {
                setUpdateDialogOpen(true);
              } else {
                runUpdateCheck(false, settings.skippedUpdateVersion);
              }
            }}
            className={`flex items-center gap-1.5 font-mono text-[12px] transition-all ${
              updateInfo?.hasUpdate
                ? "rounded-full bg-primary/14 px-2 py-0.5 font-medium text-primary ring-1 ring-inset ring-primary/30 hover:bg-primary/20"
                : "text-muted-foreground hover:text-foreground"
            }`}
            title={
              updateInfo?.hasUpdate
                ? t("status.updateAvailable", { ver: updateInfo.latestVersion })
                : t("status.checkUpdate")
            }
          >
            {checkingUpdate ? (
              <Loader2 className="h-2.5 w-2.5 animate-spin" />
            ) : updateInfo?.hasUpdate ? (
              <span className="relative inline-flex h-2 w-2 shrink-0">
                <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-primary/70" />
                <span className="relative inline-flex h-2 w-2 rounded-full bg-primary" />
              </span>
            ) : null}
            <span>
              {updateInfo?.hasUpdate
                ? `v${appVersion} → v${updateInfo.latestVersion}`
                : `v${appVersion}`}
            </span>
            {updateInfo?.hasUpdate && (
              <span className="rounded bg-primary/20 px-1 py-px font-sans text-[9.5px] font-semibold uppercase tracking-wide text-primary">
                NEW
              </span>
            )}
          </button>
        </div>
      </footer>

      {settingsMounted && (<Suspense fallback={null}>
      <SettingsDialog
        open={settingsOpen}
        onOpenChange={setSettingsOpen}
        initialTab={settingsTab}
        settings={settings}
        onSaveSettings={persistSettings}
        folders={mergedFolders}
        onAddFolder={handleAddFolder}
        onRescanFolder={handleRescanFolder}
        onRemoveFolder={handleRemoveFolder}
        onUpdateFolderOptions={handleUpdateFolderOptions}
        onOpenCuratorWorkbench={() => {
          setSettingsOpen(false);
          setCuratorOpen(true);
        }}
        onOpenFontMigration={
          isTauriRuntime() && isWindowsPlatform()
            ? () => {
                setSettingsOpen(false);
                setMigrationOpen(true);
              }
            : undefined
        }
        targetApp={targetApp}
        apiInfo={apiInfo}
        onOpenApiDocs={() => setApiDocsOpen(true)}
        onSyncCloud={async (includeSystem) => requestSyncCloud(includeSystem)}
        publishingSlim={publishingSlim}
        publishSlimResult={publishSlimResult}
        onPublishSlimIndex={handlePublishSlimIndex}
        appVersion={appVersion}
        checkingUpdate={checkingUpdate}
        onCheckForUpdates={() => runUpdateCheck(false, settings.skippedUpdateVersion)}
        onNotify={notify}
      />
      </Suspense>)}

      {apiDocsMounted && (<Suspense fallback={null}>
      <ApiDocsDialog
        open={apiDocsOpen}
        onOpenChange={setApiDocsOpen}
        apiInfo={apiInfo}
        onNotify={notify}
      />
      </Suspense>)}

      {fontResolveMounted && (<Suspense fallback={null}>
      <FontResolveDialog
        open={fontResolveOpen}
        onOpenChange={setFontResolveOpen}
        initialNames={resolveInitialNames}
        initialDocName={resolveDocName}
        initialDocPath={resolveDocPath}
        initialDocs={resolveInitialDocs}
        libraryFonts={fonts}
        apiBaseUrl={apiInfo?.baseUrl || null}
        targetApp={targetApp}
        targetMode={settings.targetMode}
        publicCatalogReady={publicCatalogReady}
        onTargetModeChange={(mode) =>
          persistSettings({ ...settings, targetMode: mode })
        }
        onResolved={async () => {
          await refreshLibrary();
        }}
        onLibraryChanged={refreshLibrary}
        onSearchFontName={handleWebSearchRawName}
        onHoverSearchFontName={
          searchHoverOverview ? handleHoverSearchRawName : undefined
        }
        onNotify={notify}
      />
      </Suspense>)}

      {compareMounted && (<Suspense fallback={null}>
      <FontCompareDialog
        open={compareOpen}
        fonts={compareFonts}
        apiBaseUrl={apiInfo?.baseUrl || null}
        previewText={settings.previewText}
        targetApp={targetApp}
        targetMode={settings.targetMode}
        onChangePreviewText={(text) =>
          persistSettings({ ...settings, previewText: text })
        }
        onRemoveFont={(id) =>
          setCompareIds((prev) => prev.filter((x) => x !== id))
        }
        onClearAll={() => setCompareIds([])}
        onApplyFont={handleApplyFont}
        onClose={() => setCompareOpen(false)}
      />
      </Suspense>)}

      {imageMatchMounted && (<Suspense fallback={null}>
      <FontImageMatchDialog
        open={imageMatchOpen}
        onOpenChange={setImageMatchOpen}
        initialImageSrc={pendingMatchImageSrc}
        onConsumeInitialImage={() => setPendingMatchImageSrc(null)}
        apiBaseUrl={apiInfo?.baseUrl || null}
        compareIds={compareIds}
        targetApp={targetApp}
        targetMode={settings.targetMode}
        ocrConfig={settings.ocr}
        aiConfig={settings.ai}
        onSetPreviewText={(text) =>
          persistSettings({ ...settings, previewText: text })
        }
        onApplyFont={handleApplyFont}
        onToggleCompare={handleToggleCompare}
        onLocateFont={(font) => {
          fontCacheRef.current.set(font.id, font);
          if (!visibleFonts.some((f) => f.id === font.id)) {
            setFilter({ kind: "all" });
            setSearchQuery("");
            setAutoFilters(DEFAULT_AUTO_FILTERS);
          }
          setSelectedFontId(font.id);
          setDetailFontId(font.id);
          setRightPanelVisible(true);
          setImageMatchOpen(false);
        }}
        onDownloadCloudFont={async (font) => {
          notify(t("notice.downloadingCloud", { name: font.displayName }));
          await downloadCloudFont(font.id);
          invalidateFontFaceFailure(font.id);
          await refreshLibrary();
          notify(t("notice.downloadedCloud", { name: font.displayName }));
        }}
        onLibraryChanged={refreshLibrary}
        onNotify={notify}
      />
      </Suspense>)}

      {auditMounted && (<Suspense fallback={null}>
      <LibraryAuditDialog
        open={auditOpen}
        onClose={() => setAuditOpen(false)}
        onLibraryChanged={refreshLibrary}
        onToast={notify}
      />
      </Suspense>)}

      {migrationMounted && (<Suspense fallback={null}>
      <FontMigrationDialog
        open={migrationOpen}
        onClose={() => setMigrationOpen(false)}
        onLibraryChanged={refreshLibrary}
        taskProgress={taskProgress}
        cancellingTask={cancellingTask}
        onCancelTask={handleCancelTask}
        onToast={notify}
      />
      </Suspense>)}

      <FolderPickerDialog
        open={folderPickerOpen}
        onOpenChange={setFolderPickerOpen}
        onAddedBridgeFolder={async (msg) => {
          await refreshLibrary();
          notify(msg);
        }}
        onAddedBrowserBundle={handleAddedBrowserBundle}
      />

      {updateDialogMounted && (<Suspense fallback={null}>
      <UpdateDialog
        open={updateDialogOpen}
        onOpenChange={setUpdateDialogOpen}
        updateInfo={updateInfo}
        progress={updateProgress}
        installing={updateInstalling}
        errorMsg={updateError}
        onConfirmInstall={handleConfirmInstallUpdate}
        onOpenReleasePage={() => {
          if (updateInfo?.releaseUrl) {
            openExternalUrl(updateInfo.releaseUrl).catch(() => {});
          }
        }}
        onSkipVersion={handleSkipUpdate}
      />
      </Suspense>)}

      <FontRenameDialog
        font={renameFont}
        onClose={() => setRenameFont(null)}
        onConfirm={handleConfirmRenameFile}
      />

      <FolderContextMenu
        folder={folderCtxMenu?.folder || null}
        subfolder={folderCtxMenu?.subfolder || null}
        position={
          folderCtxMenu ? { x: folderCtxMenu.x, y: folderCtxMenu.y } : null
        }
        canUploadPrivate={privateCloudConfigured}
        curatorMode={Boolean(settings.curatorMode)}
        includeSubfolderCount={
          folderCtxMenu ? !excludeSubfolderCountIds.has(folderCtxMenu.folder.id) : true
        }
        onClose={() => setFolderCtxMenu(null)}
        onEditRemark={(f) => setRemarkFolder(f)}
        onEditCurateOptions={(f) => setCurateFolder(f)}
        onToggleIncludeSubfolderCount={(f) => toggleFolderIncludeSubCount(f.id)}
        onRevealFolder={(f, subPath) => {
          revealInExplorer(subPath || f.path).catch((err) =>
            notify(String(err))
          );
        }}
        onRescanFolder={(f, subPath) => {
          void handleRescanFolder(f.id, subPath);
        }}
        onBatchActivateFolder={
          isTauriRuntime()
            ? (f, activated, subPath) => {
                void handleBatchActivateFolder(f, activated, subPath);
              }
            : undefined
        }
        onSyncFolder={(f) => {
          void handleSyncFolderToCloud(f);
        }}
        onRemoveFolder={(f) => {
          void handleRemoveFolder(f.id);
        }}
      />

      <FolderCurateDialog
        folder={curateFolder}
        curatorMode={Boolean(settings.curatorMode)}
        onClose={() => setCurateFolder(null)}
        onSave={handleUpdateFolderOptions}
      />

      <FolderRemarkDialog
        folder={remarkFolder}
        onClose={() => setRemarkFolder(null)}
        onConfirm={handleSaveFolderRemark}
      />

      {syncConfirmMounted && (<Suspense fallback={null}>
      <CloudSyncConfirmDialog
        open={syncConfirmOpen}
        onOpenChange={setSyncConfirmOpen}
        settings={settings}
        stats={mergedStats}
        initialIncludeSystem={syncConfirmIncludeSystem}
        onConfirm={(includeSystem) => {
          void handleSyncCloud(includeSystem);
        }}
      />
      </Suspense>)}

      {aiDialogMounted && (<Suspense fallback={null}>
      <AiCopyrightDialog
        open={aiDialogOpen}
        onOpenChange={setAiDialogOpen}
        fonts={aiTargetFonts}
        aiConfig={settings.ai || defaultSettingsFallback.ai}
        onOpenAiSettings={() => {
          setSettingsTab("ai");
          setSettingsOpen(true);
        }}
        onApplyResults={handleApplyAiCopyrightResults}
      />
      </Suspense>)}

      {/* Edge-Dock Dragging Highlight Line & Release Hint */}
      {edgeDockState.previewEdge && (
        <div className="pointer-events-none fixed inset-0 z-[70]">
          {edgeDockState.previewEdge === "left" && (
            <>
              <div className="fixed inset-y-0 left-0 w-[4px] bg-gradient-to-b from-primary/60 via-primary to-primary/60 shadow-[0_0_20px_4px_hsl(var(--primary)/0.85)]" />
              <div className="fixed inset-y-0 left-0 w-10 bg-gradient-to-r from-primary/25 to-transparent" />
              <div className="fixed left-4 top-1/2 -translate-y-1/2 rounded-full border border-primary/50 bg-popover/95 px-3 py-1 text-[12px] font-medium text-primary shadow-popover-soft">
                {t("edgeDock.previewHint")}
              </div>
            </>
          )}
          {edgeDockState.previewEdge === "right" && (
            <>
              <div className="fixed inset-y-0 right-0 w-[4px] bg-gradient-to-b from-primary/60 via-primary to-primary/60 shadow-[0_0_20px_4px_hsl(var(--primary)/0.85)]" />
              <div className="fixed inset-y-0 right-0 w-10 bg-gradient-to-l from-primary/25 to-transparent" />
              <div className="fixed right-4 top-1/2 -translate-y-1/2 rounded-full border border-primary/50 bg-popover/95 px-3 py-1 text-[12px] font-medium text-primary shadow-popover-soft">
                {t("edgeDock.previewHint")}
              </div>
            </>
          )}
          {edgeDockState.previewEdge === "top" && (
            <>
              <div className="fixed inset-x-0 top-0 h-[4px] bg-gradient-to-r from-primary/60 via-primary to-primary/60 shadow-[0_0_20px_4px_hsl(var(--primary)/0.85)]" />
              <div className="fixed inset-x-0 top-0 h-10 bg-gradient-to-b from-primary/25 to-transparent" />
              <div className="fixed left-1/2 top-4 -translate-x-1/2 rounded-full border border-primary/50 bg-popover/95 px-3 py-1 text-[12px] font-medium text-primary shadow-popover-soft">
                {t("edgeDock.previewHint")}
              </div>
            </>
          )}
        </div>
      )}
    </div>
  );
};
