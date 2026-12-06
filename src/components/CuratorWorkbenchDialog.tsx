import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  CloudOff,
  CloudUpload,
  Columns3,
  Copy,
  Download,
  Fingerprint,
  FileCheck2,
  Filter,
  FolderOpen,
  History,
  Keyboard,
  Loader2,
  Maximize2,
  MessageSquare,
  Minimize2,
  MoreHorizontal,
  Palette,
  RotateCcw,
  Search,
  ShieldCheck,
  Sparkles,
  Undo2,
  Upload,
  X,
  ZoomIn,
} from "lucide-react";
import type {
  AppSettings,
  BatchCurateRequest,
  CurationHistoryEntry,
  FontRecord,
  LicenseEvidence,
  LicenseTier,
  PublishPreviewSummary,
  TaskProgressEvent,
  WatchedFolder,
} from "../types";
import {
  BRAND_CATEGORIES,
  BRAND_LABEL_KEYS,
  SCRIPT_CATEGORIES,
  SCRIPT_LABEL_KEYS,
  classifyFont,
  formatScriptsLabel,
  getNormalizedFamilyKey,
  isCustomStyle,
  styleLabel,
  type ScriptValue,
} from "../lib/fontClassifier";
import { useStyleOptions } from "../lib/customStyles";
import {
  getPublishPreview,
  listCloudExcludedShas,
  listCurationHistory,
  listLicenseEvidence,
  saveLicenseEvidence,
  publishLicenseRegistry,
  revealInExplorer,
  setFolderOptions,
  undoLastCuration,
} from "../lib/tauri";
import {
  acquireFontFace,
  canUsePreviewSubset,
  getCachedFontFaceState,
  type FontFaceLoadResult,
} from "../lib/fontLoader";
import { useI18n } from "../lib/i18n";
import { licenseHintKey } from "../lib/licenseHint";
import type { FontSearchKind } from "../lib/webSearch";
import { cn } from "../lib/utils";
import { Button } from "./ui/button";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "./ui/dialog";
import { NEW_STYLE_OPTION, StyleCategoryManager } from "./StyleCategoryManager";
import { FontLoupeOverlay, type LoupePointer } from "./FontLoupeOverlay";
import { TaskProgressBar } from "./TaskProgressBar";
import { LicenseEvidenceDialog, type EvidenceTarget } from "./LicenseEvidenceDialog";
import {
  CONFIDENCE_LABEL,
  detectConflicts,
  expiryState,
  parseAiConfidence,
  type AiConfidence,
  type ConflictKind,
} from "../lib/licenseEvidence";

type StatusTab =
  | "all"
  | "unverified"
  | "ai"
  | "check"
  | "metadata_only"
  | "conflict"
  | "expiring"
  | "free"
  | "synced";

interface FamilyRow {
  familyKey: string;
  displayName: string;
  familyEn: string;
  representative: FontRecord;
  fontIds: string[];
  weightCount: number;
  folderIds: string[];
  filePaths: string[];
  folderLabel: string;
  isMetadataOnly: boolean;
  licenseTier: LicenseTier;
  licenseSource: string;
  style: string;
  styleOverridden: boolean;
  brand: string;
  brandOverridden: boolean;
  script: string;
  scripts: ScriptValue[];
  scriptOverridden: boolean;
  tags: string[];
  licenseNote: string;
  copyright: string;
  syncedCount: number;
  excluded: boolean;
  /** Earliest license expiry among members (ISO), if any. */
  expiresAt: string | null;
  conflicts: ConflictKind[];
  aiConfidence: AiConfidence | null;
}

interface CuratorWorkbenchDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  fonts: FontRecord[];
  folders: WatchedFolder[];
  settings: AppSettings;
  apiBaseUrl: string | null;
  publishingFull: boolean;
  syncing: boolean;
  onCurate: (request: BatchCurateRequest) => Promise<number>;
  onAiCheckFonts: (fonts: FontRecord[]) => void;
  /** Web search for a font's license (small in-app window; Ctrl/⌘-click: browser). */
  onWebSearch?: (
    font: FontRecord,
    kind: FontSearchKind,
    e: { ctrlKey: boolean; metaKey: boolean }
  ) => void;
  onPublishFullCatalog: () => Promise<void>;
  onSyncFonts: (fonts: FontRecord[]) => Promise<void>;
  onUnsyncFonts: (fontIds: string[], deleteRemote: boolean) => Promise<void>;
  /** Backend task progress (sync / unsync / publish) so it shows inside this modal too. */
  taskProgress?: TaskProgressEvent | null;
  cancellingTask?: boolean;
  onCancelTask?: () => void;
}

const PAGE_SIZE = 50;

type SortKey = "name" | "license" | "source" | "style" | "script" | "brand";

interface AttrFilter {
  tier: string;
  source: string;
  style: string;
  script: string;
  brand: string;
}
const EMPTY_ATTR_FILTER: AttrFilter = {
  tier: "all",
  source: "all",
  style: "all",
  script: "all",
  brand: "all",
};

const CLEAR_STYLE_OPTION = "__clear_style__";
const LOUPE_ZOOMS = [2, 3, 4] as const;

const DIALOG_BOUNDS_KEY = "shibafont_curator_bounds";
const MIN_DIALOG_W = 640;
const MIN_DIALOG_H = 440;

interface DialogBounds {
  x: number;
  y: number;
  width: number;
  height: number;
}

type ResizeEdge = "n" | "s" | "e" | "w" | "ne" | "nw" | "se" | "sw";

function getDefaultDialogBounds(): DialogBounds {
  const vw = typeof window !== "undefined" ? window.innerWidth : 1440;
  const vh = typeof window !== "undefined" ? window.innerHeight : 900;
  const width = Math.max(Math.min(MIN_DIALOG_W, vw - 16), Math.min(1320, Math.round(vw * 0.94)));
  const height = Math.max(Math.min(MIN_DIALOG_H, vh - 16), Math.round(vh * 0.9));
  return {
    x: Math.max(8, Math.round((vw - width) / 2)),
    y: Math.max(8, Math.round((vh - height) / 2)),
    width,
    height,
  };
}

function clampDialogBounds(b: DialogBounds): DialogBounds {
  const vw = typeof window !== "undefined" ? window.innerWidth : 1440;
  const vh = typeof window !== "undefined" ? window.innerHeight : 900;
  const maxW = Math.max(320, vw - 16);
  const maxH = Math.max(280, vh - 16);
  const minW = Math.min(MIN_DIALOG_W, maxW);
  const minH = Math.min(MIN_DIALOG_H, maxH);
  const width = Math.max(minW, Math.min(maxW, Math.round(b.width)));
  const height = Math.max(minH, Math.min(maxH, Math.round(b.height)));
  const x = Math.max(8 - width + 180, Math.min(vw - 180, Math.round(b.x)));
  const y = Math.max(4, Math.min(vh - 48, Math.round(b.y)));
  return { x, y, width, height };
}

function loadDialogBounds(): DialogBounds {
  const fallback = getDefaultDialogBounds();
  try {
    const raw = JSON.parse(
      window.localStorage.getItem(DIALOG_BOUNDS_KEY) || "null"
    ) as Partial<DialogBounds> | null;
    if (
      raw &&
      typeof raw.x === "number" &&
      typeof raw.y === "number" &&
      typeof raw.width === "number" &&
      typeof raw.height === "number" &&
      Number.isFinite(raw.x) &&
      Number.isFinite(raw.y) &&
      Number.isFinite(raw.width) &&
      Number.isFinite(raw.height)
    ) {
      return clampDialogBounds({
        x: raw.x,
        y: raw.y,
        width: raw.width,
        height: raw.height,
      });
    }
  } catch {
    /* ignore */
  }
  return fallback;
}

function normPathPrefix(raw: string): string {
  return raw.trim().replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase();
}

function filePathMatchesSubfolder(filePath: string, subfolderPath: string): boolean {
  const f = normPathPrefix(filePath);
  const p = normPathPrefix(subfolderPath);
  if (!f || !p) return false;
  return f === p || f.startsWith(`${p}/`);
}

const VIEW_STORAGE_KEY = "shibafont_curator_view";
interface SavedCuratorView {
  statusTab?: string;
  folderFilter?: string;
  attrFilter?: Partial<AttrFilter>;
  sortBy?: { key: string; desc: boolean };
}
function loadCuratorView(): SavedCuratorView {
  try {
    return JSON.parse(window.localStorage.getItem(VIEW_STORAGE_KEY) || "{}") as SavedCuratorView;
  } catch {
    return {};
  }
}
/** Table columns after the checkbox, in display order. */
type ColKey =
  | "family"
  | "source"
  | "cloud"
  | "license"
  | "style"
  | "script"
  | "brand"
  | "tags"
  | "note"
  | "action";
/** Columns the header context menu can hide (family always stays). */
const HIDEABLE_COLS: ColKey[] = [
  "source",
  "cloud",
  "license",
  "style",
  "script",
  "brand",
  "tags",
  "note",
  "action",
];
const COL_LABEL_KEYS: Record<ColKey, string> = {
  family: "curator.colFamily",
  source: "curator.colSource",
  cloud: "curator.colCloud",
  license: "curator.colLicense",
  style: "curator.colStyle",
  script: "curator.colScript",
  brand: "curator.colBrand",
  tags: "curator.colTags",
  note: "curator.colNote",
  action: "curator.colAction",
};
/**
 * Default widths (px). The family column is a minimum: it absorbs spare width.
 */
const DEFAULT_COL_WIDTHS: Record<ColKey, number> = {
  family: 220,
  source: 84,
  cloud: 108,
  license: 122,
  style: 106,
  script: 104,
  brand: 108,
  tags: 144,
  note: 152,
  action: 152,
};
const MIN_COL_WIDTHS: Record<ColKey, number> = {
  family: 150,
  source: 64,
  cloud: 72,
  license: 96,
  style: 80,
  script: 78,
  brand: 80,
  tags: 96,
  note: 96,
  action: 108,
};
const MAX_COL_WIDTH = 900;
const CHECKBOX_COL_WIDTH = 40;
/** Secondary columns folded by default to keep the list clean and scannable. */
const DEFAULT_HIDDEN_COLS: ColKey[] = ["source", "cloud", "brand", "tags", "note"];
const COLUMNS_STORAGE_KEY = "shibafont_curator_columns_v2";
interface SavedColumns {
  widths?: Partial<Record<ColKey, number>>;
  hidden?: string[];
}
function loadCuratorColumns(): { widths: Record<ColKey, number>; hidden: Set<ColKey> } {
  let saved: SavedColumns | null = null;
  try {
    const raw = window.localStorage.getItem(COLUMNS_STORAGE_KEY);
    if (raw) saved = JSON.parse(raw) as SavedColumns;
  } catch {
    /* fall back to defaults */
  }
  const widths = { ...DEFAULT_COL_WIDTHS };
  for (const key of Object.keys(DEFAULT_COL_WIDTHS) as ColKey[]) {
    const w = saved?.widths?.[key];
    if (typeof w === "number" && Number.isFinite(w)) {
      widths[key] = Math.min(MAX_COL_WIDTH, Math.max(MIN_COL_WIDTHS[key], Math.round(w)));
    }
  }
  const hidden = new Set(
    saved?.hidden
      ? saved.hidden.filter((k): k is ColKey => HIDEABLE_COLS.includes(k as ColKey))
      : DEFAULT_HIDDEN_COLS
  );
  return { widths, hidden };
}

const STATUS_TABS: StatusTab[] = [
  "all",
  "unverified",
  "ai",
  "check",
  "metadata_only",
  "free",
  "synced",
  "conflict",
  "expiring",
];
const SORT_KEYS: SortKey[] = ["name", "license", "source", "style", "script", "brand"];
const TIER_FILTER_VALUES = [
  "open_source",
  "free_commercial",
  "purchased",
  "system",
  "commercial_check",
  "restricted",
] as const;
const SOURCE_FILTER_VALUES = ["manual", "folder", "registry", "ai", "auto"] as const;

function countBy<T>(rows: T[], pick: (r: T) => string): Map<string, number> {
  const m = new Map<string, number>();
  for (const r of rows) {
    const v = pick(r);
    m.set(v, (m.get(v) || 0) + 1);
  }
  return m;
}
const TIER_ORDER: Record<string, number> = {
  restricted: 0,
  commercial_check: 1,
  system: 2,
  purchased: 3,
  free_commercial: 4,
  open_source: 5,
};
const TIER_LABEL_KEYS: Record<string, string> = {
  open_source: "license.openSource",
  free_commercial: "license.freeCommercial",
  purchased: "license.purchased",
  system: "license.system",
  commercial_check: "license.check",
  restricted: "license.restricted",
};

/** The license a conflict chip sets when clicked (null = needs a human decision). */
function conflictFixTier(c: ConflictKind, current: string): LicenseTier | null {
  switch (c) {
    case "mixedTier":
      return current as LicenseTier; // unify every weight to the family's license
    case "commercialFoundryFree":
    case "expired":
      return "restricted";
    case "systemFontOpen":
      return "system";
    case "freeFoundryRestricted":
      return "free_commercial";
    case "openLicenseText":
      return "open_source";
    default:
      return null;
  }
}

const SOURCE_ORDER: Record<string, number> = { auto: 0, ai: 1, registry: 2, folder: 3, manual: 4 };

/** Mirrors Rust `compute_publish_preview`: manual and folder-level decisions count as verified. */
const isVerifiedSource = (src: string) => src === "manual" || src === "folder";
const isSystemRow = (r: FamilyRow) =>
  r.representative.sourceType === "system" || r.representative.isInstalled;

const TIER_SELECT_CLS: Record<string, string> = {
  open_source:
    "border-emerald-500/40 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300",
  free_commercial:
    "border-emerald-500/40 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300",
  purchased: "border-sky-500/40 bg-sky-500/10 text-sky-700 dark:text-sky-300",
  system: "border-teal-500/40 bg-teal-500/10 text-teal-700 dark:text-teal-300",
  commercial_check:
    "border-amber-500/40 bg-amber-500/10 text-amber-700 dark:text-amber-300",
  restricted: "border-rose-500/40 bg-rose-500/10 text-rose-700 dark:text-rose-300",
};

const PREVIEW_SPECIMEN_EXTRA = "AaBb123";

const SortHeader: React.FC<{
  label: string;
  active: boolean;
  desc: boolean;
  onClick: () => void;
}> = ({ label, active, desc, onClick }) => (
  <button
    type="button"
    onClick={onClick}
    className={cn(
      "-mx-1 inline-flex max-w-full items-center gap-1 rounded px-1 py-0.5 transition-colors hover:bg-accent hover:text-foreground",
      active && "text-foreground"
    )}
  >
    <span className="truncate">{label}</span>
    <span className={cn("shrink-0 text-[10px]", active ? "opacity-90" : "opacity-0")}>
      {desc ? "▼" : "▲"}
    </span>
  </button>
);

const CuratorFamilyPreviewName: React.FC<{
  font: FontRecord;
  text: string;
  apiBaseUrl: string | null;
  title?: string;
  loupeEnabled?: boolean;
  onLoupeChange?: (
    target: { font: FontRecord; text: string; pointer: LoupePointer } | null
  ) => void;
}> = ({ font, text, apiBaseUrl, title, loupeEnabled = false, onLoupeChange }) => {
  const ref = useRef<HTMLSpanElement>(null);
  const [visible, setVisible] = useState(false);
  const mode = canUsePreviewSubset(font, text + PREVIEW_SPECIMEN_EXTRA)
    ? "preview"
    : "full";
  const [face, setFace] = useState<FontFaceLoadResult>(() =>
    getCachedFontFaceState(font, mode)
  );

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    if (typeof IntersectionObserver === "undefined") {
      setVisible(true);
      return;
    }
    const io = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) {
          setVisible(true);
          io.disconnect();
        }
      },
      { rootMargin: "120px" }
    );
    io.observe(el);
    return () => io.disconnect();
  }, []);

  useEffect(() => {
    if (!visible) return;
    const cached = getCachedFontFaceState(font, mode);
    if (cached.status === "loaded") {
      setFace(cached);
      return;
    }
    let cancelled = false;
    const handle = acquireFontFace(font, apiBaseUrl, { mode, dwellMs: 40 });
    handle.promise.then((res) => {
      if (!cancelled) setFace(res);
    });
    return () => {
      cancelled = true;
      handle.cancel();
    };
  }, [visible, font, apiBaseUrl, mode]);

  const handleMouseMove = (e: React.MouseEvent<HTMLSpanElement>) => {
    if (!loupeEnabled || !onLoupeChange) return;
    const el = ref.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    let onText = true;
    const textNode = el.firstChild;
    if (textNode && textNode.nodeType === Node.TEXT_NODE && (textNode.textContent?.length ?? 0) > 0) {
      try {
        const range = document.createRange();
        range.selectNodeContents(textNode);
        const textRect = range.getBoundingClientRect();
        const pad = 8;
        onText =
          e.clientX >= textRect.left - pad &&
          e.clientX <= textRect.right + pad &&
          e.clientY >= textRect.top - pad &&
          e.clientY <= textRect.bottom + pad;
      } catch {
        onText = true;
      }
    }
    onLoupeChange({
      font,
      text,
      pointer: {
        x: e.clientX,
        y: e.clientY,
        relX: e.clientX - rect.left,
        relY: e.clientY - rect.top,
        specimenWidth: rect.width,
        specimenHeight: rect.height,
        fontSize: 20,
        onText,
      },
    });
  };

  const loaded = face.status === "loaded";
  return (
    <span
      ref={ref}
      title={loupeEnabled ? undefined : title}
      onMouseMove={handleMouseMove}
      onMouseLeave={() => {
        if (loupeEnabled && onLoupeChange) onLoupeChange(null);
      }}
      className={cn(
        "block min-w-0 truncate text-[20px] leading-7 text-foreground transition-opacity",
        loupeEnabled && "cursor-zoom-in",
        !loaded && "opacity-80"
      )}
      style={loaded ? { fontFamily: face.cssFamily } : undefined}
    >
      {text}
    </span>
  );
};

const SOURCE_RANK: Record<string, number> = {
  manual: 5,
  folder: 4,
  ai: 3,
  registry: 2,
  auto: 1,
};

function parseCsvRows(text: string): string[][] {
  const clean = text.replace(/^\uFEFF/, "");
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let inQuotes = false;

  for (let i = 0; i < clean.length; i++) {
    const ch = clean[i];
    if (inQuotes) {
      if (ch === '"') {
        if (clean[i + 1] === '"') {
          field += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ",") {
      row.push(field);
      field = "";
    } else if (ch === "\r") {
      if (clean[i + 1] === "\n") i++;
      row.push(field);
      rows.push(row);
      row = [];
      field = "";
    } else if (ch === "\n") {
      row.push(field);
      rows.push(row);
      row = [];
      field = "";
    } else {
      field += ch;
    }
  }
  if (field.length > 0 || row.length > 0) {
    row.push(field);
    rows.push(row);
  }
  return rows;
}

function escapeCsvCell(val: string): string {
  if (/[",\r\n]/.test(val)) {
    return `"${val.replace(/"/g, '""')}"`;
  }
  return val;
}

export const CuratorWorkbenchDialog: React.FC<CuratorWorkbenchDialogProps> = ({
  open,
  onOpenChange,
  fonts,
  folders,
  settings,
  apiBaseUrl,
  publishingFull,
  syncing,
  onCurate,
  onAiCheckFonts,
  onWebSearch,
  onPublishFullCatalog,
  onSyncFonts,
  onUnsyncFonts,
  taskProgress,
  cancellingTask,
  onCancelTask,
}) => {
  const { t } = useI18n();
  /** Toast inside the dialog: the modal overlay blocks the main window's status bar. */
  const [toast, setToast] = useState<{
    id: number;
    msg: string;
    action?: { label: string; run: () => void };
  } | null>(null);
  const toastTimerRef = useRef<number | null>(null);
  const showToast = useCallback(
    (msg: string, action?: { label: string; run: () => void }) => {
      if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current);
      const id = Date.now();
      setToast({ id, msg, action });
      toastTimerRef.current = window.setTimeout(
        () => setToast((cur) => (cur?.id === id ? null : cur)),
        action ? 6000 : 3000
      );
    },
    []
  );
  useEffect(
    () => () => {
      if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current);
    },
    []
  );
  useEffect(() => {
    if (!open) setToast(null);
  }, [open]);
  const contentRef = useRef<HTMLDivElement | null>(null);
  const tableBoxRef = useRef<HTMLDivElement | null>(null);
  const [contentEl, setContentEl] = useState<HTMLDivElement | null>(null);
  const [tableBoxEl, setTableBoxEl] = useState<HTMLDivElement | null>(null);
  const [dialogBounds, setDialogBounds] = useState<DialogBounds>(loadDialogBounds);
  const dialogBoundsRef = useRef<DialogBounds>(dialogBounds);
  dialogBoundsRef.current = dialogBounds;
  const restoreBoundsRef = useRef<DialogBounds | null>(null);
  const [dialogMaximized, setDialogMaximized] = useState(false);
  const [movingOrResizing, setMovingOrResizing] = useState(false);

  // Keep dialog within viewport when window resizes or dialog opens
  useEffect(() => {
    if (!open) return;
    setDialogBounds((prev) => clampDialogBounds(prev));
    const onWinResize = () => setDialogBounds((prev) => clampDialogBounds(prev));
    window.addEventListener("resize", onWinResize);
    return () => window.removeEventListener("resize", onWinResize);
  }, [open]);

  // Persist dialog bounds once drag/resize finishes
  useEffect(() => {
    if (movingOrResizing) return;
    try {
      window.localStorage.setItem(DIALOG_BOUNDS_KEY, JSON.stringify(dialogBounds));
    } catch {
      /* ignore */
    }
  }, [dialogBounds, movingOrResizing]);

  const startDialogMove = (e: React.MouseEvent<HTMLElement>) => {
    if (e.button !== 0 || dialogMaximized) return;
    const el = e.target as HTMLElement | null;
    if (el?.closest("button, input, select, textarea, a, [role='button']")) return;
    e.preventDefault();
    setRowMenu(null);
    setColMenu(null);
    setMoreMenu(null);
    setLoupeTarget(null);
    const startX = e.clientX;
    const startY = e.clientY;
    const origin = dialogBoundsRef.current;
    const body = document.body;
    const prevCursor = body.style.cursor;
    const prevSelect = body.style.userSelect;
    body.style.cursor = "grabbing";
    body.style.userSelect = "none";
    setMovingOrResizing(true);

    const onMove = (ev: MouseEvent) => {
      const next = clampDialogBounds({
        ...origin,
        x: origin.x + (ev.clientX - startX),
        y: origin.y + (ev.clientY - startY),
      });
      setDialogBounds(next);
    };
    const onUp = () => {
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
      body.style.cursor = prevCursor;
      body.style.userSelect = prevSelect;
      setMovingOrResizing(false);
    };
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
  };

  const startDialogResize = (edge: ResizeEdge, e: React.MouseEvent<HTMLElement>) => {
    if (e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    setRowMenu(null);
    setColMenu(null);
    setMoreMenu(null);
    setLoupeTarget(null);
    const startX = e.clientX;
    const startY = e.clientY;
    const origin = dialogBoundsRef.current;
    const cursorMap: Record<ResizeEdge, string> = {
      n: "ns-resize",
      s: "ns-resize",
      e: "ew-resize",
      w: "ew-resize",
      ne: "nesw-resize",
      sw: "nesw-resize",
      nw: "nwse-resize",
      se: "nwse-resize",
    };
    const body = document.body;
    const prevCursor = body.style.cursor;
    const prevSelect = body.style.userSelect;
    body.style.cursor = cursorMap[edge];
    body.style.userSelect = "none";
    setMovingOrResizing(true);

    const onMove = (ev: MouseEvent) => {
      const dx = ev.clientX - startX;
      const dy = ev.clientY - startY;
      const vw = window.innerWidth;
      const vh = window.innerHeight;
      const maxW = Math.max(320, vw - 16);
      const maxH = Math.max(280, vh - 16);
      const minW = Math.min(MIN_DIALOG_W, maxW);
      const minH = Math.min(MIN_DIALOG_H, maxH);

      let { x, y, width, height } = origin;
      if (edge.includes("e")) {
        width = Math.max(minW, Math.min(vw - x - 8, origin.width + dx));
      }
      if (edge.includes("s")) {
        height = Math.max(minH, Math.min(vh - y - 8, origin.height + dy));
      }
      if (edge.includes("w")) {
        const right = origin.x + origin.width;
        const clampedX = Math.max(8, Math.min(right - minW, origin.x + dx));
        x = clampedX;
        width = right - clampedX;
      }
      if (edge.includes("n")) {
        const bottom = origin.y + origin.height;
        const clampedY = Math.max(4, Math.min(bottom - minH, origin.y + dy));
        y = clampedY;
        height = bottom - clampedY;
      }
      setDialogBounds({
        x: Math.round(x),
        y: Math.round(y),
        width: Math.round(width),
        height: Math.round(height),
      });
    };
    const onUp = () => {
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
      body.style.cursor = prevCursor;
      body.style.userSelect = prevSelect;
      setMovingOrResizing(false);
    };
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
  };

  const toggleMaximizeDialog = (e?: React.MouseEvent<HTMLElement>) => {
    if (e) {
      const el = e.target as HTMLElement | null;
      if (el?.closest("button, input, select, textarea, a, [role='button']")) return;
    }
    setRowMenu(null);
    setColMenu(null);
    setMoreMenu(null);
    setLoupeTarget(null);
    if (dialogMaximized) {
      setDialogMaximized(false);
      if (restoreBoundsRef.current) {
        setDialogBounds(clampDialogBounds(restoreBoundsRef.current));
      } else {
        setDialogBounds(getDefaultDialogBounds());
      }
    } else {
      restoreBoundsRef.current = dialogBoundsRef.current;
      setDialogMaximized(true);
    }
  };
  const [savedColumns] = useState(loadCuratorColumns);
  const [colWidths, setColWidths] = useState<Record<ColKey, number>>(savedColumns.widths);
  const [hiddenCols, setHiddenCols] = useState<Set<ColKey>>(savedColumns.hidden);
  const [resizingCol, setResizingCol] = useState<ColKey | null>(null);
  /** Header right-click menu (show / hide columns), relative to the dialog box. */
  const [colMenu, setColMenu] = useState<{ top: number; left: number } | null>(null);
  /** Row right-click context menu, relative to the dialog box. */
  const [rowMenu, setRowMenu] = useState<{
    top: number;
    left: number;
    row: FamilyRow;
    targets: FamilyRow[];
  } | null>(null);
  /** Hover optical magnifier on preview names (enabled by default at 3x). */
  const [loupeEnabled, setLoupeEnabled] = useState(true);
  const [loupeZoom, setLoupeZoom] = useState<number>(3);
  const [loupeTarget, setLoupeTarget] = useState<{
    font: FontRecord;
    text: string;
    pointer: LoupePointer;
  } | null>(null);
  const [tableBoxWidth, setTableBoxWidth] = useState(0);
  const colShown = (key: ColKey) => key === "family" || !hiddenCols.has(key);
  const sumWidths = (keys: ColKey[]) =>
    keys.reduce((sum, k) => sum + (colShown(k) ? colWidths[k] : 0), CHECKBOX_COL_WIDTH);
  const ALL_COLS: ColKey[] = [
    "family",
    "source",
    "cloud",
    "license",
    "style",
    "script",
    "brand",
    "tags",
    "note",
    "action",
  ];
  const fullTableWidth = sumWidths(ALL_COLS);
  /**
   * Narrow window: source badge moves under the family name, tags + note share a column.
   * Decided from the shown columns at their default (or narrower) widths, so widening a
   * column scrolls the table instead of switching layouts under the pointer.
   */
  const fitWidth = ALL_COLS.reduce(
    (sum, k) => sum + (colShown(k) ? Math.min(colWidths[k], DEFAULT_COL_WIDTHS[k]) : 0),
    CHECKBOX_COL_WIDTH
  );
  const compactTable = tableBoxWidth > 0 && tableBoxWidth < fitWidth;
  const showSourceCol = colShown("source") && !compactTable;
  const showNoteCol = colShown("note") && !compactTable;
  /** In the narrow layout the tags column also carries the note. */
  const noteInTagsCol = compactTable && colShown("note");
  const showTagsCol = colShown("tags") || noteInTagsCol;
  const tableMinWidth = compactTable
    ? sumWidths(["family", "cloud", "license", "style", "script", "brand", "action"]) +
      (showTagsCol ? colWidths.tags : 0)
    : fullTableWidth;
  /** Narrow dialog: header buttons collapse to icons so the title stays readable. */
  const [compactHeader, setCompactHeader] = useState(false);
  const moreBtnRef = useRef<HTMLButtonElement>(null);
  /** Position of the bulk "More" menu, relative to the dialog box. */
  const [moreMenu, setMoreMenu] = useState<{ top: number; right: number } | null>(null);
  const [localProgress, setLocalProgress] = useState<{
    label: string;
    detail?: string;
    current: number;
    total: number;
  } | null>(null);
  const [savedView] = useState(loadCuratorView);
  const [statusTab, setStatusTab] = useState<StatusTab>(() =>
    STATUS_TABS.includes(savedView.statusTab as StatusTab)
      ? (savedView.statusTab as StatusTab)
      : "unverified"
  );
  const [sortBy, setSortBy] = useState<{ key: SortKey; desc: boolean }>(() =>
    savedView.sortBy && SORT_KEYS.includes(savedView.sortBy.key as SortKey)
      ? { key: savedView.sortBy.key as SortKey, desc: Boolean(savedView.sortBy.desc) }
      : { key: "name", desc: false }
  );
  const [folderFilter, setFolderFilter] = useState<string>(
    () => savedView.folderFilter || "all"
  );
  /** Attribute filters, combined with the status tab, folder and search. */
  const [attrFilter, setAttrFilter] = useState<AttrFilter>(() => ({
    ...EMPTY_ATTR_FILTER,
    ...(savedView.attrFilter || {}),
  }));
  useEffect(() => {
    try {
      window.localStorage.setItem(
        VIEW_STORAGE_KEY,
        JSON.stringify({ statusTab, folderFilter, attrFilter, sortBy })
      );
    } catch {
      /* storage unavailable */
    }
  }, [statusTab, folderFilter, attrFilter, sortBy]);
  const [searchQuery, setSearchQuery] = useState("");
  const [page, setPage] = useState(1);
  const [selectedKeys, setSelectedKeys] = useState<Set<string>>(new Set());
  const [activeKey, setActiveKey] = useState<string | null>(null);
  const [bulkTagsInput, setBulkTagsInput] = useState("");
  const [busy, setBusy] = useState(false);
  const [publishingReg, setPublishingReg] = useState(false);
  const [preview, setPreview] = useState<PublishPreviewSummary | null>(null);
  const [excludedShas, setExcludedShas] = useState<Set<string>>(new Set());
  const [unsyncTargets, setUnsyncTargets] = useState<FamilyRow[] | null>(null);
  const [unsyncDeleteRemote, setUnsyncDeleteRemote] = useState(true);
  const [unsyncing, setUnsyncing] = useState(false);
  const [history, setHistory] = useState<CurationHistoryEntry[]>([]);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [toolsMenuOpen, setToolsMenuOpen] = useState(false);
  const [moreViewsOpen, setMoreViewsOpen] = useState(false);
  const [filtersOpen, setFiltersOpen] = useState(false);
  const colBtnRef = useRef<HTMLButtonElement>(null);
  const [undoing, setUndoing] = useState(false);
  const styleOptions = useStyleOptions(fonts);
  /** Open style manager; when `fontIds` is set, a newly created style is applied to them. */
  const [styleMgr, setStyleMgr] = useState<{ fontIds?: string[]; families?: number } | null>(
    null
  );
  const csvInputRef = useRef<HTMLInputElement>(null);
  const anchorKeyRef = useRef<string | null>(null);

  const cloudReady = Boolean(
    (settings.syncMode === "r2_s3" &&
      settings.r2.endpoint.trim() &&
      settings.r2.bucket.trim() &&
      settings.r2.accessKeyId.trim() &&
      settings.r2.secretAccessKey.trim()) ||
      (settings.syncMode === "cloud_api" && settings.cloudApi.workerUrl.trim())
  );

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    listCloudExcludedShas()
      .then((list) => {
        if (!cancelled) setExcludedShas(new Set(list));
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [open, fonts]);

  const r2Ready = Boolean(
    settings.syncMode === "r2_s3" &&
      settings.r2.endpoint.trim() &&
      settings.r2.bucket.trim() &&
      settings.r2.accessKeyId.trim() &&
      settings.r2.secretAccessKey.trim()
  );

  const folderMap = useMemo(() => {
    const map = new Map<string, WatchedFolder>();
    for (const f of folders) map.set(f.id, f);
    return map;
  }, [folders]);

  const refreshPreview = useCallback(async () => {
    if (!open) return;
    try {
      const p = await getPublishPreview(settings);
      setPreview(p);
    } catch {
      // ignore in browser fallback without bridge
    }
  }, [open, settings]);

  useEffect(() => {
    if (open) {
      void refreshPreview();
    }
  }, [open, fonts, refreshPreview]);

  const [evidenceMap, setEvidenceMap] = useState<Map<string, LicenseEvidence>>(new Map());
  const [evidenceTarget, setEvidenceTarget] = useState<EvidenceTarget | null>(null);
  const refreshEvidence = useCallback(async () => {
    const list = await listLicenseEvidence();
    setEvidenceMap(new Map(list.map((e) => [e.familyKey, e])));
  }, []);
  useEffect(() => {
    if (open) void refreshEvidence();
  }, [open, refreshEvidence]);

  const refreshHistory = useCallback(async () => {
    if (!open) return;
    try {
      setHistory(await listCurationHistory(50));
    } catch {
      // ignore when bridge unavailable
    }
  }, [open]);

  useEffect(() => {
    if (open) void refreshHistory();
    else setHistoryOpen(false);
  }, [open, refreshHistory]);

  const familyRows = useMemo<FamilyRow[]>(() => {
    const groups = new Map<string, FontRecord[]>();
    for (const f of fonts) {
      if (f.sourceType === "public") continue;
      const key = getNormalizedFamilyKey(f) || f.id;
      const arr = groups.get(key);
      if (arr) arr.push(f);
      else groups.set(key, [f]);
    }

    const out: FamilyRow[] = [];
    for (const [familyKey, members] of groups.entries()) {
      const sorted = [...members].sort((a, b) => {
        const ra = SOURCE_RANK[a.licenseSource || (a.licenseManual ? "manual" : "auto")] || 1;
        const rb = SOURCE_RANK[b.licenseSource || (b.licenseManual ? "manual" : "auto")] || 1;
        if (rb !== ra) return rb - ra;
        return (
          Math.abs((a.weightClass || 400) - 400) -
            Math.abs((b.weightClass || 400) - 400) ||
          Number(a.isItalic) - Number(b.isItalic)
        );
      });
      const rep = sorted[0];
      const autoClass = classifyFont(rep);
      const src = rep.licenseManual
        ? "manual"
        : rep.licenseSource || "auto";

      const fids = new Set<string>();
      let isMetadataOnly = false;
      const folderNames: string[] = [];
      const tagSet = new Set<string>();
      let note = "";
      let copyright = "";

      for (const m of members) {
        if (m.folderId) {
          fids.add(m.folderId);
          const wf = folderMap.get(m.folderId);
          if (wf) {
            if (wf.metadataOnly) isMetadataOnly = true;
            if (!folderNames.includes(wf.name)) folderNames.push(wf.name);
          }
        }
        for (const tg of m.tags) {
          if (tg.trim()) tagSet.add(tg.trim());
        }
        if (!note && m.licenseNote?.trim()) note = m.licenseNote.trim();
        if (!copyright && m.copyright?.trim()) copyright = m.copyright.trim();
      }

      const folderLabel =
        folderNames.length > 0
          ? folderNames.join(" / ")
          : rep.sourceType === "system" || rep.isInstalled
            ? t("curator.systemFonts")
            : "本地";
      const expiresAt =
        members
          .map((m) => m.licenseExpiresAt?.trim() || "")
          .filter(Boolean)
          .sort()[0] || null;
      const syncedCount = members.filter(
        (m) => m.cloudSynced || m.filePath.startsWith("cloud://")
      ).length;

      out.push({
        familyKey,
        displayName: rep.familyZh?.trim() || rep.displayName,
        familyEn: rep.familyEn,
        representative: rep,
        fontIds: members.map((m) => m.id),
        weightCount: members.length,
        folderIds: Array.from(fids),
        filePaths: members.map((m) => m.filePath),
        folderLabel,
        isMetadataOnly,
        licenseTier: (rep.licenseTier as LicenseTier) || "commercial_check",
        licenseSource: src,
        style: isCustomStyle(rep.styleOverride) ? rep.styleOverride : "",
        styleOverridden: isCustomStyle(rep.styleOverride),
        brand: rep.brandOverride || autoClass.brand,
        brandOverridden: Boolean(rep.brandOverride),
        script: rep.scriptOverride || autoClass.scripts.join(","),
        scripts: autoClass.scripts,
        scriptOverridden: Boolean(rep.scriptOverride),
        tags: Array.from(tagSet),
        licenseNote: note,
        copyright,
        syncedCount,
        excluded: syncedCount === 0 && members.some((m) => excludedShas.has(m.fileSha256)),
        expiresAt,
        conflicts: detectConflicts(
          members,
          (rep.licenseTier as LicenseTier) || "commercial_check",
          rep.brandOverride || autoClass.brand,
          expiresAt
        ),
        aiConfidence: src === "ai" ? parseAiConfidence(note) : null,
      });
    }

    out.sort((a, b) => a.displayName.localeCompare(b.displayName, "zh-CN"));
    return out;
  }, [fonts, folderMap, excludedShas]);

  const tabCounts = useMemo(() => {
    let unverified = 0;
    let ai = 0;
    let check = 0;
    let metadataOnly = 0;
    let free = 0;
    let synced = 0;
    let conflict = 0;
    let expiring = 0;
    for (const r of familyRows) {
      if (r.conflicts.length) conflict++;
      if (expiryState(r.expiresAt)) expiring++;
      if (!isVerifiedSource(r.licenseSource)) unverified++;
      if (r.licenseSource === "ai") ai++;
      if (r.licenseTier === "commercial_check") check++;
      if (r.isMetadataOnly) metadataOnly++;
      if (r.licenseTier === "open_source" || r.licenseTier === "free_commercial")
        free++;
      if (r.syncedCount > 0) synced++;
    }
    return {
      all: familyRows.length,
      unverified,
      ai,
      check,
      metadata_only: metadataOnly,
      free,
      synced,
      conflict,
      expiring,
    };
  }, [familyRows]);

  useEffect(() => {
    if (
      folderFilter !== "all" &&
      folderFilter !== "system" &&
      folders.length > 0
    ) {
      if (folderFilter.startsWith("sub:")) {
        const subPath = folderFilter.slice(4);
        const exists = folders.some((f) =>
          (f.subfolders || []).some((s) => s.path === subPath)
        );
        if (!exists) setFolderFilter("all");
      } else if (!folders.some((f) => f.id === folderFilter)) {
        setFolderFilter("all");
      }
    }
  }, [folders, folderFilter]);

  /** Rows in the current status tab and search, before the folder and attribute filters. */
  const tabRows = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return familyRows.filter((r) => {
      if (statusTab === "synced" && r.syncedCount === 0) return false;
      if (statusTab === "unverified" && isVerifiedSource(r.licenseSource))
        return false;
      if (statusTab === "ai" && r.licenseSource !== "ai") return false;
      if (statusTab === "check" && r.licenseTier !== "commercial_check")
        return false;
      if (statusTab === "metadata_only" && !r.isMetadataOnly) return false;
      if (statusTab === "conflict" && r.conflicts.length === 0) return false;
      if (statusTab === "expiring" && !expiryState(r.expiresAt)) return false;
      if (
        statusTab === "free" &&
        r.licenseTier !== "open_source" &&
        r.licenseTier !== "free_commercial"
      ) {
        return false;
      }

      if (q) {
        const hay = [
          r.displayName,
          r.familyEn,
          r.representative.postscriptName,
          r.copyright,
          r.licenseNote,
          r.tags.join(" "),
          r.folderLabel,
        ]
          .join(" ")
          .toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [familyRows, statusTab, searchQuery]);

  /** Families per folder / 2nd-level subfolder (and system fonts) within the current tab and search. */
  const folderCounts = useMemo(() => {
    const byId = new Map<string, number>();
    const bySub = new Map<string, number>();
    let system = 0;
    const allSubs = folders.flatMap((f) => f.subfolders || []);
    for (const r of tabRows) {
      for (const id of r.folderIds) byId.set(id, (byId.get(id) || 0) + 1);
      if (isSystemRow(r)) system++;
      for (const sub of allSubs) {
        if (r.filePaths.some((fp) => filePathMatchesSubfolder(fp, sub.path))) {
          bySub.set(sub.path, (bySub.get(sub.path) || 0) + 1);
        }
      }
    }
    return { byId, bySub, system };
  }, [tabRows, folders]);

  const baseRows = useMemo(() => {
    if (folderFilter === "all") return tabRows;
    if (folderFilter === "system") return tabRows.filter(isSystemRow);
    if (folderFilter.startsWith("sub:")) {
      const subPath = folderFilter.slice(4);
      return tabRows.filter((r) =>
        r.filePaths.some((fp) => filePathMatchesSubfolder(fp, subPath))
      );
    }
    return tabRows.filter((r) => r.folderIds.includes(folderFilter));
  }, [tabRows, folderFilter]);

  /** Counts for the attribute filter dropdowns (within the current tab / folder / search). */
  const attrCounts = useMemo(() => {
    const style = new Map<string, number>();
    const script = new Map<string, number>();
    for (const r of baseRows) {
      const sk = r.style || "none";
      style.set(sk, (style.get(sk) || 0) + 1);
      for (const sc of r.scripts) {
        script.set(sc, (script.get(sc) || 0) + 1);
      }
    }
    return {
      tier: countBy(baseRows, (r) => r.licenseTier),
      source: countBy(baseRows, (r) => r.licenseSource),
      style,
      script,
      brand: countBy(baseRows, (r) => r.brand),
    };
  }, [baseRows]);
  const activeFilterCount =
    Number(attrFilter.tier !== "all") +
    Number(attrFilter.source !== "all") +
    Number(attrFilter.style !== "all") +
    Number(attrFilter.script !== "all") +
    Number(attrFilter.brand !== "all") +
    Number(folderFilter !== "all");
  const attrFilterActive = activeFilterCount > 0;

  const filteredRows = useMemo(() => {
    const rows = baseRows.filter(
      (r) =>
        (attrFilter.tier === "all" || r.licenseTier === attrFilter.tier) &&
        (attrFilter.source === "all" || r.licenseSource === attrFilter.source) &&
        (attrFilter.style === "all" ||
          (attrFilter.style === "none" ? !r.style : r.style === attrFilter.style)) &&
        (attrFilter.script === "all" ||
          r.scripts.includes(attrFilter.script as ScriptValue)) &&
        (attrFilter.brand === "all" || r.brand === attrFilter.brand)
    );
    if (sortBy.key === "name" && !sortBy.desc) return rows;
    const val = (r: FamilyRow): number | string => {
      switch (sortBy.key) {
        case "license":
          return TIER_ORDER[r.licenseTier] ?? 1;
        case "source":
          return SOURCE_ORDER[r.licenseSource] ?? 0;
        case "style":
          return styleLabel(r.style, t);
        case "script":
          return formatScriptsLabel(r.scripts, t);
        case "brand":
          return r.brand;
        default:
          return r.displayName;
      }
    };
    const dir = sortBy.desc ? -1 : 1;
    return [...rows].sort((a, b) => {
      const va = val(a);
      const vb = val(b);
      const c =
        typeof va === "number" && typeof vb === "number"
          ? va - vb
          : String(va).localeCompare(String(vb), "zh-CN");
      return c * dir || a.displayName.localeCompare(b.displayName, "zh-CN");
    });
  }, [baseRows, attrFilter, sortBy, t]);

  const totalPages = Math.max(1, Math.ceil(filteredRows.length / PAGE_SIZE));
  const safePage = Math.min(page, totalPages);
  const pageRows = useMemo(
    () =>
      filteredRows.slice((safePage - 1) * PAGE_SIZE, safePage * PAGE_SIZE),
    [filteredRows, safePage]
  );

  useEffect(() => {
    setPage(1);
    setLoupeTarget(null);
  }, [statusTab, folderFilter, searchQuery, sortBy, attrFilter]);

  useEffect(() => {
    if (!open || !loupeEnabled) setLoupeTarget(null);
  }, [open, loupeEnabled, page]);

  useEffect(() => {
    if (!open) setRowMenu(null);
  }, [open]);

  useEffect(() => {
    if (!rowMenu) return;
    const onDown = (e: MouseEvent) => {
      if (!(e.target as HTMLElement).closest("[data-row-menu]")) setRowMenu(null);
    };
    const onResize = () => setRowMenu(null);
    const onScroll = (e: Event) => {
      if (e.target instanceof HTMLElement && e.target.closest("[data-row-menu]")) return;
      setRowMenu(null);
    };
    window.addEventListener("mousedown", onDown);
    window.addEventListener("resize", onResize);
    window.addEventListener("scroll", onScroll, true);
    return () => {
      window.removeEventListener("mousedown", onDown);
      window.removeEventListener("resize", onResize);
      window.removeEventListener("scroll", onScroll, true);
    };
  }, [rowMenu]);

  const undoRef = useRef<() => void>(() => {});
  const toggleSort = (key: SortKey) =>
    setSortBy((prev) =>
      prev.key === key ? { key, desc: !prev.desc } : { key, desc: false }
    );

  const runCurate = useCallback(
    async (req: BatchCurateRequest, opts?: { silent?: boolean }) => {
      setBusy(true);
      setLocalProgress({
        label: t("curator.progressSaving"),
        detail: t("curator.progressFonts", { count: req.fontIds.length }),
        current: 0,
        total: 0,
      });
      try {
        const count = await onCurate(req);
        setLocalProgress((p) => p && { ...p, label: t("curator.progressRefreshing") });
        await refreshPreview();
        void refreshHistory();
        if (count > 0 && !opts?.silent) {
          showToast(t("curator.savedCount", { count }), {
            label: t("curator.undoShort"),
            run: () => undoRef.current(),
          });
        }
        return count;
      } finally {
        setBusy(false);
        setLocalProgress(null);
      }
    },
    [onCurate, refreshPreview, refreshHistory, t, showToast]
  );

  const lastUndoable = history.find((h) => !h.undone) || null;

  // Observe via element state (not refs): the dialog content mounts after this
  // component's first effects run, so a ref read in an effect can still be null.
  useEffect(() => {
    if (!tableBoxEl) return;
    const ro = new ResizeObserver(([entry]) => {
      setTableBoxWidth(Math.round(entry.contentRect.width));
    });
    ro.observe(tableBoxEl);
    return () => ro.disconnect();
  }, [tableBoxEl]);
  useEffect(() => {
    if (!contentEl) return;
    const ro = new ResizeObserver(([entry]) => {
      setCompactHeader(entry.contentRect.width < 1000);
    });
    ro.observe(contentEl);
    return () => ro.disconnect();
  }, [contentEl]);

  useEffect(() => {
    if (!moreMenu) return;
    const onDown = (e: MouseEvent) => {
      const el = e.target as HTMLElement;
      if (!el.closest("[data-bulk-more]")) setMoreMenu(null);
    };
    const close = () => setMoreMenu(null);
    window.addEventListener("mousedown", onDown);
    window.addEventListener("resize", close);
    // capture: also catches scrolling inside the table / bulk bar
    window.addEventListener("scroll", close, true);
    return () => {
      window.removeEventListener("mousedown", onDown);
      window.removeEventListener("resize", close);
      window.removeEventListener("scroll", close, true);
    };
  }, [moreMenu]);

  useEffect(() => {
    if (selectedKeys.size === 0) setMoreMenu(null);
  }, [selectedKeys]);

  const toggleMoreMenu = () => {
    if (moreMenu) {
      setMoreMenu(null);
      return;
    }
    const btn = moreBtnRef.current?.getBoundingClientRect();
    const box = contentRef.current?.getBoundingClientRect();
    if (!btn || !box) return;
    setMoreMenu({ top: btn.bottom - box.top + 6, right: box.right - btn.right });
  };

  // Proportionally auto-adjust visible column widths whenever the dialog/table container resizes.
  const prevTableBoxWidthRef = useRef<number>(0);
  useEffect(() => {
    if (!open) {
      prevTableBoxWidthRef.current = 0;
      return;
    }
    if (tableBoxWidth <= CHECKBOX_COL_WIDTH) return;
    const prevW = prevTableBoxWidthRef.current;
    prevTableBoxWidthRef.current = tableBoxWidth;
    if (prevW <= CHECKBOX_COL_WIDTH || resizingCol) return;
    if (Math.abs(tableBoxWidth - prevW) < 4) return;

    const scale = (tableBoxWidth - CHECKBOX_COL_WIDTH) / (prevW - CHECKBOX_COL_WIDTH);
    const visibleKeys: ColKey[] = [
      "family",
      ...(showSourceCol ? (["source"] as ColKey[]) : []),
      ...(colShown("cloud") ? (["cloud"] as ColKey[]) : []),
      ...(colShown("license") ? (["license"] as ColKey[]) : []),
      ...(colShown("style") ? (["style"] as ColKey[]) : []),
      ...(colShown("script") ? (["script"] as ColKey[]) : []),
      ...(colShown("brand") ? (["brand"] as ColKey[]) : []),
      ...(showTagsCol ? (["tags"] as ColKey[]) : []),
      ...(showNoteCol ? (["note"] as ColKey[]) : []),
      ...(colShown("action") ? (["action"] as ColKey[]) : []),
    ];

    setColWidths((prev) => {
      const next = { ...prev };
      let changed = false;
      for (const k of visibleKeys) {
        const cap =
          k === "family" || k === "tags" || k === "note"
            ? MAX_COL_WIDTH
            : Math.max(DEFAULT_COL_WIDTHS[k] * 2, 240);
        const target = Math.min(
          cap,
          Math.max(MIN_COL_WIDTHS[k], Math.round(prev[k] * scale))
        );
        if (target !== prev[k]) {
          next[k] = target;
          changed = true;
        }
      }
      return changed ? next : prev;
    });
  }, [open, tableBoxWidth, resizingCol, showSourceCol, showTagsCol, showNoteCol, hiddenCols]);

  // Remember column widths and visibility (not on every pixel of a drag).
  useEffect(() => {
    if (resizingCol) return;
    try {
      window.localStorage.setItem(
        COLUMNS_STORAGE_KEY,
        JSON.stringify({ widths: colWidths, hidden: Array.from(hiddenCols) })
      );
    } catch {
      /* storage unavailable */
    }
  }, [colWidths, hiddenCols, resizingCol]);

  /** Drag a header's right edge to resize adjacent columns 1:1 with the pointer. */
  const startColResize = (key: ColKey, e: React.MouseEvent<HTMLElement>) => {
    if (e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    const visibleCols: ColKey[] = [
      "family",
      ...(showSourceCol ? (["source"] as ColKey[]) : []),
      ...(colShown("cloud") ? (["cloud"] as ColKey[]) : []),
      ...(colShown("license") ? (["license"] as ColKey[]) : []),
      ...(colShown("style") ? (["style"] as ColKey[]) : []),
      ...(colShown("script") ? (["script"] as ColKey[]) : []),
      ...(colShown("brand") ? (["brand"] as ColKey[]) : []),
      ...(showTagsCol ? (["tags"] as ColKey[]) : []),
      ...(showNoteCol ? (["note"] as ColKey[]) : []),
      ...(colShown("action") ? (["action"] as ColKey[]) : []),
    ];
    const idx = visibleCols.indexOf(key);
    const nextKey: ColKey | null =
      idx >= 0 && idx + 1 < visibleCols.length ? visibleCols[idx + 1] : null;
    const th = e.currentTarget.closest("th");
    const startWidth = th ? th.getBoundingClientRect().width : colWidths[key];
    const startNextWidth = nextKey ? colWidths[nextKey] : 0;
    const startFamStored = colWidths.family;
    const startX = e.clientX;
    const body = document.body;
    const prevCursor = body.style.cursor;
    const prevSelect = body.style.userSelect;
    body.style.cursor = "col-resize";
    body.style.userSelect = "none";
    setResizingCol(key);

    const onMove = (ev: MouseEvent) => {
      const dx = Math.round(ev.clientX - startX);
      if (key === "family" && nextKey) {
        const minNext = MIN_COL_WIDTHS[nextKey];
        const maxShrinkNext = Math.max(0, startNextWidth - minNext);
        if (dx <= maxShrinkNext) {
          const nextW = Math.min(MAX_COL_WIDTH, Math.max(minNext, startNextWidth - dx));
          const famW = Math.min(startFamStored, Math.max(MIN_COL_WIDTHS.family, Math.round(startWidth + dx)));
          setColWidths((prev) =>
            prev[nextKey] === nextW && prev.family === famW
              ? prev
              : { ...prev, [nextKey]: nextW, family: famW }
          );
        } else {
          const famW = Math.min(MAX_COL_WIDTH, Math.max(MIN_COL_WIDTHS.family, Math.round(startWidth + dx)));
          setColWidths((prev) =>
            prev[nextKey] === minNext && prev.family === famW
              ? prev
              : { ...prev, [nextKey]: minNext, family: famW }
          );
        }
        return;
      }

      const curW = Math.min(
        MAX_COL_WIDTH,
        Math.max(MIN_COL_WIDTHS[key], Math.round(startWidth + dx))
      );
      if (nextKey) {
        const actualDx = curW - startWidth;
        const nextW = Math.min(
          MAX_COL_WIDTH,
          Math.max(MIN_COL_WIDTHS[nextKey], Math.round(startNextWidth - actualDx))
        );
        setColWidths((prev) =>
          prev[key] === curW && prev[nextKey] === nextW
            ? prev
            : { ...prev, [key]: curW, [nextKey]: nextW }
        );
      } else {
        setColWidths((prev) => (prev[key] === curW ? prev : { ...prev, [key]: curW }));
      }
    };
    const onUp = () => {
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
      body.style.cursor = prevCursor;
      body.style.userSelect = prevSelect;
      setResizingCol(null);
    };
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
  };

  const resetColWidth = (key: ColKey) =>
    setColWidths((prev) => ({ ...prev, [key]: DEFAULT_COL_WIDTHS[key] }));

  const toggleColHidden = (key: ColKey) =>
    setHiddenCols((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });

  const openColMenuFromBtn = () => {
    if (colMenu) {
      setColMenu(null);
      return;
    }
    const btn = colBtnRef.current?.getBoundingClientRect();
    const box = contentRef.current?.getBoundingClientRect();
    if (!btn || !box) return;
    const menuW = 208;
    const menuH = 36 + HIDEABLE_COLS.length * 30 + 78;
    setColMenu({
      top: Math.max(8, Math.min(btn.bottom - box.top + 6, box.height - menuH - 8)),
      left: Math.max(8, Math.min(btn.right - box.left - menuW, box.width - menuW - 8)),
    });
  };

  useEffect(() => {
    if (!toolsMenuOpen && !moreViewsOpen && !historyOpen) return;
    const onDown = (e: MouseEvent) => {
      const el = e.target as HTMLElement | null;
      if (toolsMenuOpen && !el?.closest("[data-tools-menu]")) setToolsMenuOpen(false);
      if (moreViewsOpen && !el?.closest("[data-more-views]")) setMoreViewsOpen(false);
      if (historyOpen && !el?.closest("[data-history-popover]")) setHistoryOpen(false);
    };
    window.addEventListener("mousedown", onDown);
    return () => window.removeEventListener("mousedown", onDown);
  }, [toolsMenuOpen, moreViewsOpen, historyOpen]);

  useEffect(() => {
    if (!open) {
      setToolsMenuOpen(false);
      setMoreViewsOpen(false);
    }
  }, [open]);

  const openColMenu = (e: React.MouseEvent) => {
    e.preventDefault();
    const box = contentRef.current?.getBoundingClientRect();
    if (!box) return;
    const menuW = 208;
    const menuH = 36 + HIDEABLE_COLS.length * 30 + 44;
    setColMenu({
      top: Math.max(8, Math.min(e.clientY - box.top, box.height - menuH - 8)),
      left: Math.max(8, Math.min(e.clientX - box.left, box.width - menuW - 8)),
    });
  };

  useEffect(() => {
    if (!colMenu) return;
    const onDown = (e: MouseEvent) => {
      if (!(e.target as HTMLElement).closest("[data-col-menu]")) setColMenu(null);
    };
    const close = () => setColMenu(null);
    window.addEventListener("mousedown", onDown);
    window.addEventListener("resize", close);
    window.addEventListener("scroll", close, true);
    return () => {
      window.removeEventListener("mousedown", onDown);
      window.removeEventListener("resize", close);
      window.removeEventListener("scroll", close, true);
    };
  }, [colMenu]);

  const handleUndo = useCallback(async () => {
    if (undoing) return;
    setUndoing(true);
    try {
      const res = await undoLastCuration();
      if (res.undone) {
        showToast(
          `${t("curator.undoDone", { count: res.restored })}${
            preview?.lastRegistryPublishAt ? t("curator.undoRepublishHint") : ""
          }`
        );
      } else {
        showToast(t("curator.undoNothing"));
      }
      await refreshHistory();
      await refreshPreview();
    } catch (err) {
      showToast(String(err));
    } finally {
      setUndoing(false);
    }
  }, [undoing, showToast, t, refreshHistory, refreshPreview, preview]);
  undoRef.current = () => void handleUndo();

  // Global Escape key handler: closes sub-menus/overlays first, then closes the workbench dialog.
  useEffect(() => {
    if (!open) return;
    const onEsc = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      // Let nested child dialogs handle Escape themselves
      if (evidenceTarget || styleMgr) return;
      e.preventDefault();
      e.stopPropagation();
      if (rowMenu) {
        setRowMenu(null);
      } else if (colMenu) {
        setColMenu(null);
      } else if (moreMenu) {
        setMoreMenu(null);
      } else if (toolsMenuOpen) {
        setToolsMenuOpen(false);
      } else if (moreViewsOpen) {
        setMoreViewsOpen(false);
      } else if (historyOpen) {
        setHistoryOpen(false);
      } else if (unsyncTargets) {
        if (!unsyncing) setUnsyncTargets(null);
      } else {
        onOpenChange(false);
      }
    };
    window.addEventListener("keydown", onEsc, true);
    return () => window.removeEventListener("keydown", onEsc, true);
  }, [
    open,
    evidenceTarget,
    styleMgr,
    rowMenu,
    colMenu,
    moreMenu,
    toolsMenuOpen,
    moreViewsOpen,
    historyOpen,
    unsyncTargets,
    unsyncing,
    onOpenChange,
  ]);

  // Keyboard shortcuts for rapid review
  useEffect(() => {
    if (!open || pageRows.length === 0) return;
    const onKeyDown = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === "INPUT" || tag === "SELECT" || tag === "TEXTAREA") return;
      if (unsyncTargets) return;

      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "a") {
        e.preventDefault();
        setSelectedKeys(new Set(filteredRows.map((r) => r.familyKey)));
        return;
      }
      if ((e.ctrlKey || e.metaKey) && !e.shiftKey && e.key.toLowerCase() === "z") {
        e.preventDefault();
        void handleUndo();
        return;
      }

      const idx = activeKey
        ? pageRows.findIndex((r) => r.familyKey === activeKey)
        : -1;

      if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        e.preventDefault();
        const nextIdx =
          e.key === "ArrowDown"
            ? Math.min(pageRows.length - 1, idx + 1)
            : idx <= 0
              ? 0
              : idx - 1;
        const nextKey = pageRows[nextIdx].familyKey;
        setActiveKey(nextKey);
        if (e.shiftKey) {
          setSelectedKeys((prev) => {
            const next = new Set(prev);
            if (activeKey) next.add(activeKey);
            next.add(nextKey);
            return next;
          });
        } else {
          anchorKeyRef.current = nextKey;
        }
      } else if (["1", "2", "3", "4", "5", "6"].includes(e.key) && idx >= 0) {
        e.preventDefault();
        const tiers: LicenseTier[] = [
          "open_source",
          "free_commercial",
          "purchased",
          "commercial_check",
          "restricted",
          "system",
        ];
        const row = pageRows[idx];
        // Remember the next row now: in filtered tabs the current row may disappear.
        const nextKey = pageRows[idx + 1]?.familyKey;
        void runCurate({
          fontIds: row.fontIds,
          licenseTier: tiers[Number(e.key) - 1],
          licenseSource: "manual",
        }).then(() => {
          if (nextKey) setActiveKey(nextKey);
        });
      } else if (e.key === "Enter" && idx >= 0) {
        e.preventDefault();
        const row = pageRows[idx];
        const nextKey = pageRows[idx + 1]?.familyKey;
        void runCurate({
          fontIds: row.fontIds,
          licenseTier: row.licenseTier,
          licenseSource: "manual",
        }).then(() => {
          if (nextKey) setActiveKey(nextKey);
        });
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, pageRows, filteredRows, activeKey, runCurate, unsyncTargets, handleUndo]);

  useEffect(() => {
    if (!activeKey) return;
    const el = tableBoxRef.current?.querySelector<HTMLElement>(
      `tr[data-family-key="${CSS.escape(activeKey)}"]`
    );
    el?.scrollIntoView({ block: "nearest" });
  }, [activeKey]);

  const selectedRows = useMemo(
    () => familyRows.filter((r) => selectedKeys.has(r.familyKey)),
    [familyRows, selectedKeys]
  );
  const selectedFontIds = useMemo(
    () => selectedRows.flatMap((r) => r.fontIds),
    [selectedRows]
  );
  const selectedSyncedCount = useMemo(
    () => selectedRows.filter((r) => r.syncedCount > 0).length,
    [selectedRows]
  );

  const openRowMenu = (row: FamilyRow, e: React.MouseEvent) => {
    const el = e.target as HTMLElement | null;
    if (el?.closest("input, select, textarea")) return;
    e.preventDefault();
    e.stopPropagation();
    const box = contentRef.current?.getBoundingClientRect();
    if (!box) return;
    setLoupeTarget(null);
    setColMenu(null);
    setMoreMenu(null);
    setActiveKey(row.familyKey);
    const targets =
      selectedKeys.has(row.familyKey) && selectedRows.length > 0
        ? selectedRows
        : [row];
    const menuW = 256;
    const estH = 420;
    const left = Math.max(8, Math.min(e.clientX - box.left, box.width - menuW - 8));
    const top = Math.max(8, Math.min(e.clientY - box.top, Math.max(8, box.height - estH - 8)));
    setRowMenu({ top, left, row, targets });
  };

  const toggleSelectRow = (key: string) => {
    setSelectedKeys((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
    anchorKeyRef.current = key;
  };

  const selectRange = (key: string, additive: boolean) => {
    const anchor = anchorKeyRef.current;
    const a = anchor ? filteredRows.findIndex((r) => r.familyKey === anchor) : -1;
    const b = filteredRows.findIndex((r) => r.familyKey === key);
    if (a < 0 || b < 0) {
      toggleSelectRow(key);
      return;
    }
    const [s, e] = a < b ? [a, b] : [b, a];
    const rangeKeys = filteredRows.slice(s, e + 1).map((r) => r.familyKey);
    setSelectedKeys((prev) => {
      const next = additive ? new Set(prev) : new Set<string>();
      for (const k of rangeKeys) next.add(k);
      return next;
    });
  };

  const handleRowClick = (row: FamilyRow, e: React.MouseEvent) => {
    setActiveKey(row.familyKey);
    if (e.shiftKey) {
      selectRange(row.familyKey, e.ctrlKey || e.metaKey);
      return;
    }
    if (e.ctrlKey || e.metaKey) {
      toggleSelectRow(row.familyKey);
      return;
    }
    anchorKeyRef.current = row.familyKey;
  };

  const handleCheckboxClick = (row: FamilyRow, e: React.MouseEvent) => {
    e.stopPropagation();
    setActiveKey(row.familyKey);
    if (e.shiftKey) {
      selectRange(row.familyKey, true);
    } else {
      toggleSelectRow(row.familyKey);
    }
  };

  const fontsById = useMemo(() => {
    const m = new Map<string, FontRecord>();
    for (const f of fonts) m.set(f.id, f);
    return m;
  }, [fonts]);

  const handleSyncRows = async (rows: FamilyRow[]) => {
    if (!cloudReady) {
      showToast(t("curator.cloudNotReady"));
      return;
    }
    const targets = rows
      .filter((r) => !r.isMetadataOnly)
      .flatMap((r) => r.fontIds)
      .map((id) => fontsById.get(id))
      .filter((f): f is FontRecord => Boolean(f))
      .filter((f) => !f.filePath.startsWith("cloud://"));
    if (targets.length === 0) return;
    await onSyncFonts(targets);
  };

  const requestUnsync = (rows: FamilyRow[]) => {
    if (!cloudReady) {
      showToast(t("curator.cloudNotReady"));
      return;
    }
    if (rows.length === 0) return;
    setUnsyncDeleteRemote(true);
    setUnsyncTargets(rows);
  };

  const confirmUnsync = async () => {
    if (!unsyncTargets) return;
    setUnsyncing(true);
    try {
      await onUnsyncFonts(
        unsyncTargets.flatMap((r) => r.fontIds),
        unsyncDeleteRemote
      );
      await refreshPreview();
      setUnsyncTargets(null);
    } finally {
      setUnsyncing(false);
    }
  };

  const handleExportCsv = () => {
    const header = [
      "familyKey",
      "displayName",
      "familyEn",
      "weightCount",
      "folder",
      "metadataOnly",
      "licenseTier",
      "licenseSource",
      "style",
      "brand",
      "script",
      "tags",
      "licenseNote",
      "copyright",
    ];
    const lines = [header.join(",")];
    for (const r of filteredRows) {
      lines.push(
        [
          r.familyKey,
          r.displayName,
          r.familyEn,
          String(r.weightCount),
          r.folderLabel,
          r.isMetadataOnly ? "1" : "0",
          r.licenseTier,
          r.licenseSource,
          r.style,
          r.brand,
          r.script,
          r.tags.join("|"),
          r.licenseNote,
          r.copyright,
        ]
          .map(escapeCsvCell)
          .join(",")
      );
    }
    const blob = new Blob(["\uFEFF" + lines.join("\r\n")], {
      type: "text/csv;charset=utf-8",
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `shibafont-curation-${new Date().toISOString().slice(0, 10)}.csv`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
    showToast(t("curator.csvExported", { count: filteredRows.length }));
  };

  const handleImportCsv = async (file: File) => {
    const text = await file.text();
    const rows = parseCsvRows(text);
    if (rows.length < 2) {
      showToast(t("curator.csvEmpty"));
      return;
    }
    const header = rows[0].map((h) => h.trim());
    const col = (name: string) => header.indexOf(name);
    const idxKey = col("familyKey");
    const idxName = col("displayName");
    const idxTier = col("licenseTier");
    const idxSource = col("licenseSource");
    const idxStyle = col("style");
    const idxBrand = col("brand");
    const idxScript = col("script");
    const idxTags = col("tags");
    const idxNote = col("licenseNote");

    const byKey = new Map(familyRows.map((r) => [r.familyKey, r]));
    const byName = new Map(
      familyRows.map((r) => [r.displayName.trim().toLowerCase(), r])
    );

    setBusy(true);
    let updatedFamilies = 0;
    const dataRows = rows.slice(1);
    let processed = 0;
    setLocalProgress({
      label: t("curator.progressCsv"),
      current: 0,
      total: dataRows.length,
    });
    try {
      for (const rawRow of dataRows) {
        processed++;
        setLocalProgress((p) => p && { ...p, current: processed });
        if (rawRow.every((c) => !c.trim())) continue;
        const fk = idxKey >= 0 ? (rawRow[idxKey] || "").trim() : "";
        const dn = idxName >= 0 ? (rawRow[idxName] || "").trim().toLowerCase() : "";
        const target = (fk && byKey.get(fk)) || (dn && byName.get(dn));
        if (!target) continue;

        const tier = idxTier >= 0 ? (rawRow[idxTier] || "").trim() : "";
        const src = idxSource >= 0 ? (rawRow[idxSource] || "").trim() : "";
        const style = idxStyle >= 0 ? (rawRow[idxStyle] || "").trim() : "";
        const brand = idxBrand >= 0 ? (rawRow[idxBrand] || "").trim() : "";
        const script = idxScript >= 0 ? (rawRow[idxScript] || "").trim() : "";
        const tagsRaw = idxTags >= 0 ? (rawRow[idxTags] || "").trim() : "";
        const note = idxNote >= 0 ? (rawRow[idxNote] || "").trim() : "";

        const tags = tagsRaw
          ? tagsRaw
              .split(/[|,，]/)
              .map((s) => s.trim())
              .filter(Boolean)
          : undefined;

        await onCurate({
          fontIds: target.fontIds,
          licenseTier: tier || undefined,
          licenseSource: src || "manual",
          licenseNote: note || undefined,
          clearLicenseNote: idxNote >= 0 && !note,
          styleOverride: style || undefined,
          brandOverride: brand || undefined,
          scriptOverride: script || undefined,
          tags,
          mergeTags: false,
        });
        updatedFamilies++;
      }
      await refreshPreview();
      showToast(
        updatedFamilies > 0
          ? t("curator.csvImported", { count: updatedFamilies })
          : t("curator.csvEmpty")
      );
    } finally {
      setBusy(false);
      setLocalProgress(null);
    }
  };

  const handlePublishRegistry = async () => {
    setPublishingReg(true);
    try {
      const msg = await publishLicenseRegistry(settings, false);
      showToast(msg);
      await refreshPreview();
    } catch (err) {
      showToast(String(err));
    } finally {
      setPublishingReg(false);
    }
  };

  const sourceBadge = (src: string) => {
    switch (src) {
      case "manual":
        return {
          label: t("license.sourceManual"),
          cls: "border-emerald-500/40 bg-emerald-500/12 text-emerald-600 dark:text-emerald-400",
        };
      case "ai":
        return {
          label: t("license.sourceAi"),
          cls: "border-violet-500/40 bg-violet-500/12 text-violet-600 dark:text-violet-400",
        };
      case "folder":
        return {
          label: t("license.sourceFolder"),
          cls: "border-sky-500/40 bg-sky-500/12 text-sky-600 dark:text-sky-400",
        };
      case "registry":
        return {
          label: t("license.sourceRegistry"),
          cls: "border-primary/40 bg-primary/12 text-primary",
        };
      default:
        return {
          label: t("license.sourceAuto"),
          cls: "border-border bg-muted/60 text-muted-foreground",
        };
    }
  };

  const allPageSelected =
    pageRows.length > 0 && pageRows.every((r) => selectedKeys.has(r.familyKey));
  const hiddenSelectedCount = (() => {
    if (selectedKeys.size === 0) return 0;
    let visible = 0;
    for (const r of filteredRows) if (selectedKeys.has(r.familyKey)) visible++;
    return selectedRows.length - visible;
  })();
  const somePageSelected =
    !allPageSelected && pageRows.some((r) => selectedKeys.has(r.familyKey));

  const cloudBadge = (row: FamilyRow) => {
    if (row.isMetadataOnly) {
      return {
        icon: <Fingerprint className="h-3 w-3" />,
        label: t("curator.cloudMetaOnly"),
        cls: "border-amber-500/35 bg-amber-500/10 text-amber-700 dark:text-amber-300",
      };
    }
    if (row.syncedCount > 0) {
      return {
        icon: <CloudUpload className="h-3 w-3" />,
        label: t("curator.cloudSynced", {
          synced: row.syncedCount,
          total: row.weightCount,
        }),
        cls: "border-sky-500/35 bg-sky-500/10 text-sky-700 dark:text-sky-300",
      };
    }
    if (row.excluded) {
      return {
        icon: <CloudOff className="h-3 w-3" />,
        label: t("curator.cloudExcluded"),
        cls: "border-rose-500/35 bg-rose-500/10 text-rose-700 dark:text-rose-300",
      };
    }
    return {
      icon: null,
      label: t("curator.cloudNone"),
      cls: "border-border bg-muted/50 text-muted-foreground",
    };
  };

  const primaryTabs: { id: StatusTab; label: string; count: number }[] = [
    { id: "all", label: t("curator.tabAll"), count: tabCounts.all },
    { id: "unverified", label: t("curator.tabUnverified"), count: tabCounts.unverified },
    { id: "check", label: t("curator.tabCheck"), count: tabCounts.check },
    { id: "synced", label: t("curator.tabSynced"), count: tabCounts.synced },
  ];
  const secondaryTabs: { id: StatusTab; label: string; count: number; alert?: boolean }[] = [
    { id: "free", label: t("curator.tabFree"), count: tabCounts.free },
    { id: "ai", label: t("curator.tabAi"), count: tabCounts.ai },
    {
      id: "metadata_only",
      label: t("curator.tabMetadataOnly"),
      count: tabCounts.metadata_only,
    },
    { id: "conflict", label: t("curator.tabConflict"), count: tabCounts.conflict, alert: true },
    { id: "expiring", label: t("curator.tabExpiring"), count: tabCounts.expiring, alert: true },
  ];
  const activeSecondaryTab = secondaryTabs.find((x) => x.id === statusTab) || null;
  const secondaryAlertCount = tabCounts.conflict + tabCounts.expiring;

  const activeFilterChips: { key: string; label: string; clear: () => void }[] = [];
  if (attrFilter.tier !== "all") {
    activeFilterChips.push({
      key: "tier",
      label: t(TIER_LABEL_KEYS[attrFilter.tier] || "curator.filterTierAll"),
      clear: () => setAttrFilter((f) => ({ ...f, tier: "all" })),
    });
  }
  if (attrFilter.source !== "all") {
    activeFilterChips.push({
      key: "source",
      label: sourceBadge(attrFilter.source).label,
      clear: () => setAttrFilter((f) => ({ ...f, source: "all" })),
    });
  }
  if (attrFilter.style !== "all") {
    activeFilterChips.push({
      key: "style",
      label:
        attrFilter.style === "none"
          ? t("filter.styleUnclassified")
          : styleLabel(attrFilter.style, t),
      clear: () => setAttrFilter((f) => ({ ...f, style: "all" })),
    });
  }
  if (attrFilter.script !== "all") {
    activeFilterChips.push({
      key: "script",
      label: t(SCRIPT_LABEL_KEYS[attrFilter.script as ScriptValue] || "curator.filterScriptAll"),
      clear: () => setAttrFilter((f) => ({ ...f, script: "all" })),
    });
  }
  if (attrFilter.brand !== "all") {
    activeFilterChips.push({
      key: "brand",
      label: t(BRAND_LABEL_KEYS[attrFilter.brand as keyof typeof BRAND_LABEL_KEYS] || "curator.filterBrandAll"),
      clear: () => setAttrFilter((f) => ({ ...f, brand: "all" })),
    });
  }
  if (folderFilter !== "all") {
    let flabel = t("curator.systemFonts");
    if (folderFilter !== "system") {
      if (folderFilter.startsWith("sub:")) {
        const sp = folderFilter.slice(4);
        const found = folders.flatMap((f) => f.subfolders || []).find((s) => s.path === sp);
        flabel = found?.name || sp;
      } else {
        flabel = folderMap.get(folderFilter)?.name || folderFilter;
      }
    }
    activeFilterChips.push({
      key: "folder",
      label: flabel,
      clear: () => setFolderFilter("all"),
    });
  }

  const expiryNoticeShownRef = useRef(false);
  useEffect(() => {
    if (!open) {
      expiryNoticeShownRef.current = false;
      return;
    }
    if (expiryNoticeShownRef.current || tabCounts.expiring === 0) return;
    expiryNoticeShownRef.current = true;
    showToast(t("curator.expiringNotice", { count: tabCounts.expiring }));
  }, [open, tabCounts.expiring, showToast, t]);

  const highAiRows = filteredRows.filter(
    (r) => r.licenseSource === "ai" && r.aiConfidence === "high"
  );

  const addBulkTags = () => {
    const tags = bulkTagsInput
      .split(/[,，]/)
      .map((s) => s.trim())
      .filter(Boolean);
    if (tags.length > 0) {
      void runCurate({
        fontIds: selectedFontIds,
        tags,
        mergeTags: true,
      }).then(() => setBulkTagsInput(""));
    }
  };

  const filterSelectCls = (active: boolean) =>
    cn(
      "h-7 w-auto min-w-[104px] max-w-[172px] rounded-md border bg-background px-2 text-[11.5px] focus:border-primary focus:outline-none",
      active ? "border-primary/50 bg-primary/[0.06] font-medium text-primary" : "border-border text-foreground"
    );

  const bulkSelectCls =
    "h-8 w-[124px] shrink-0 rounded-lg border border-border bg-background text-[12px] text-foreground focus:border-primary focus:outline-none";
  const cellInputCls =
    "h-7 w-full rounded-md border border-transparent bg-transparent px-2 text-[12px] text-foreground placeholder:text-muted-foreground/45 transition-colors hover:border-border hover:bg-background/80 focus:border-primary focus:bg-background focus:outline-none";
  const divider = <span className="mx-0.5 h-5 w-px shrink-0 bg-border" />;
  const headCls = "relative px-3 align-middle font-medium";
  /** Right-edge grip of a header cell: drag to resize, double-click to reset. */
  const resizeHandle = (key: ColKey) => (
    <span
      role="separator"
      aria-orientation="vertical"
      aria-label={t("curator.colResizeHint")}
      title={t("curator.colResizeHint")}
      onMouseDown={(e) => startColResize(key, e)}
      onDoubleClick={(e) => {
        e.stopPropagation();
        resetColWidth(key);
      }}
      onClick={(e) => e.stopPropagation()}
      className={cn(
        "absolute inset-y-0 -right-1.5 z-[2] w-3 cursor-col-resize",
        "after:absolute after:inset-y-2 after:left-1/2 after:-translate-x-1/2 after:w-px after:rounded-full after:transition-colors",
        resizingCol === key
          ? "after:w-0.5 after:bg-primary"
          : "after:bg-transparent group-hover/head:after:bg-border/80 hover:after:w-0.5 hover:after:bg-primary/80"
      )}
    />
  );

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        ref={(el) => {
          contentRef.current = el;
          setContentEl(el);
        }}
        style={
          dialogMaximized
            ? {
                left: 0,
                top: 0,
                width: "100vw",
                height: "100vh",
                maxWidth: "none",
                maxHeight: "none",
                transform: "none",
              }
            : {
                left: dialogBounds.x,
                top: dialogBounds.y,
                width: dialogBounds.width,
                height: dialogBounds.height,
                maxWidth: "none",
                maxHeight: "none",
                transform: "none",
              }
        }
        className={cn(
          "flex flex-col gap-0 overflow-hidden p-0 translate-x-0 translate-y-0 animate-none",
          dialogMaximized && "rounded-none border-0"
        )}
        onEscapeKeyDown={(e) => {
          if (rowMenu) {
            e.preventDefault();
            setRowMenu(null);
          } else if (colMenu) {
            e.preventDefault();
            setColMenu(null);
          } else if (moreMenu) {
            e.preventDefault();
            setMoreMenu(null);
          } else if (toolsMenuOpen) {
            e.preventDefault();
            setToolsMenuOpen(false);
          } else if (moreViewsOpen) {
            e.preventDefault();
            setMoreViewsOpen(false);
          } else if (historyOpen) {
            e.preventDefault();
            setHistoryOpen(false);
          } else if (unsyncTargets) {
            e.preventDefault();
            if (!unsyncing) setUnsyncTargets(null);
          }
        }}
      >
        {/* Maximize / Restore button right next to DialogClose */}
        <button
          type="button"
          onClick={() => toggleMaximizeDialog()}
          title={dialogMaximized ? t("curator.restoreWindow") : t("curator.maximizeWindow")}
          aria-label={dialogMaximized ? t("curator.restoreWindow") : t("curator.maximizeWindow")}
          className="absolute right-10 top-2.5 z-40 rounded-md p-1 text-muted-foreground transition-colors hover:bg-accent hover:text-foreground focus:outline-none"
        >
          {dialogMaximized ? (
            <Minimize2 className="h-3.5 w-3.5" />
          ) : (
            <Maximize2 className="h-3.5 w-3.5" />
          )}
        </button>

        {/* 8-direction resize hit edges & corners (hidden while maximized) */}
        {!dialogMaximized && (
          <>
            <div
              onMouseDown={(e) => startDialogResize("n", e)}
              className="absolute inset-x-3 top-0 z-40 h-1.5 cursor-ns-resize"
            />
            <div
              onMouseDown={(e) => startDialogResize("s", e)}
              className="absolute inset-x-3 bottom-0 z-40 h-1.5 cursor-ns-resize"
            />
            <div
              onMouseDown={(e) => startDialogResize("w", e)}
              className="absolute inset-y-3 left-0 z-40 w-1.5 cursor-ew-resize"
            />
            <div
              onMouseDown={(e) => startDialogResize("e", e)}
              className="absolute inset-y-3 right-0 z-40 w-1.5 cursor-ew-resize"
            />
            <div
              onMouseDown={(e) => startDialogResize("nw", e)}
              className="absolute left-0 top-0 z-40 h-3 w-3 cursor-nwse-resize"
            />
            <div
              onMouseDown={(e) => startDialogResize("ne", e)}
              className="absolute right-0 top-0 z-40 h-3 w-3 cursor-nesw-resize"
            />
            <div
              onMouseDown={(e) => startDialogResize("sw", e)}
              className="absolute bottom-0 left-0 z-40 h-3 w-3 cursor-nesw-resize"
            />
            <div
              onMouseDown={(e) => startDialogResize("se", e)}
              className="group/grip absolute bottom-0 right-0 z-40 flex h-3.5 w-3.5 cursor-nwse-resize items-end justify-end p-[2px]"
            >
              <svg
                viewBox="0 0 10 10"
                className="h-2.5 w-2.5 text-muted-foreground/45 transition-colors group-hover/grip:text-primary"
              >
                <path d="M9 1L1 9M9 5L5 9" stroke="currentColor" strokeWidth="1.2" strokeLinecap="round" />
              </svg>
            </div>
          </>
        )}

        {/* Header (drag to move, double-click to maximize/restore) */}
        <DialogHeader
          onMouseDown={startDialogMove}
          onDoubleClick={toggleMaximizeDialog}
          className={cn(
            "shrink-0 select-none space-y-0 border-b border-border px-4 py-2.5 text-left",
            !dialogMaximized && "cursor-grab active:cursor-grabbing"
          )}
        >
          <div className="flex items-center justify-between gap-3 pr-14">
            <div className="flex min-w-0 items-center gap-2.5" title={t("curator.subtitle")}>
              <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md bg-primary/12 text-primary">
                <ShieldCheck className="h-4 w-4" />
              </span>
              <DialogTitle className="truncate text-[14px] font-semibold leading-5">
                {t("curator.title")}
              </DialogTitle>
              <span className="hidden shrink-0 rounded-md bg-muted/70 px-1.5 py-0.5 font-mono text-[11px] tabular-nums text-muted-foreground sm:inline-flex">
                {filteredRows.length}
                {filteredRows.length !== tabCounts.all ? ` / ${tabCounts.all}` : ""}
              </span>
            </div>

            <div className="flex shrink-0 items-center gap-1.5">
              {/* Compact Loupe toggle */}
              <div className="inline-flex h-7 items-center rounded-md border border-border bg-background/80 p-0.5 text-xs">
                <button
                  type="button"
                  onClick={() => setLoupeEnabled((v) => !v)}
                  title={t("curator.loupeHint")}
                  className={cn(
                    "inline-flex h-6 items-center gap-1 rounded px-1.5 text-[11px] transition-colors",
                    loupeEnabled
                      ? "bg-primary/15 font-medium text-primary"
                      : "text-muted-foreground hover:text-foreground"
                  )}
                >
                  <ZoomIn className="h-3.5 w-3.5" />
                  {!compactHeader && <span>{t("curator.loupeLabel")}</span>}
                </button>
                {loupeEnabled && (
                  <button
                    type="button"
                    onClick={() =>
                      setLoupeZoom((z) => {
                        const i = LOUPE_ZOOMS.indexOf(z as (typeof LOUPE_ZOOMS)[number]);
                        return LOUPE_ZOOMS[(i + 1) % LOUPE_ZOOMS.length];
                      })
                    }
                    title={t("curator.loupeCycleZoom")}
                    className="inline-flex h-6 items-center rounded px-1.5 font-mono text-[11px] font-semibold text-primary hover:bg-primary/10"
                  >
                    {loupeZoom}x
                  </button>
                )}
              </div>

              {/* Undo */}
              <Button
                type="button"
                size="icon-sm"
                variant="outline"
                disabled={undoing || !lastUndoable}
                title={
                  lastUndoable
                    ? `${t("curator.undoTitle", { label: lastUndoable.action })} (Ctrl+Z)`
                    : t("curator.undoNothing")
                }
                onClick={() => void handleUndo()}
                className="h-7 w-7"
              >
                {undoing ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Undo2 className="h-3.5 w-3.5" />
                )}
              </Button>

              {/* Folded Tools Menu: Style categories, History, Export/Import CSV */}
              <input
                ref={csvInputRef}
                type="file"
                accept=".csv,text/csv"
                className="hidden"
                onChange={(e) => {
                  const file = e.target.files?.[0];
                  e.target.value = "";
                  if (file) void handleImportCsv(file);
                }}
              />
              <div className="relative" data-tools-menu>
                <Button
                  type="button"
                  size="sm"
                  variant={toolsMenuOpen || historyOpen ? "secondary" : "outline"}
                  onClick={() => {
                    setHistoryOpen(false);
                    setToolsMenuOpen((v) => !v);
                  }}
                  title={t("curator.toolsMenu")}
                  className="h-7 gap-1 px-2.5 text-[11.5px]"
                >
                  <MoreHorizontal className="h-3.5 w-3.5" />
                  {!compactHeader && <span>{t("curator.toolsMenu")}</span>}
                </Button>

                {toolsMenuOpen && (
                  <div className="absolute right-0 top-[calc(100%+6px)] z-40 w-44 rounded-xl border border-border bg-popover p-1 text-[12px] text-popover-foreground shadow-xl">
                    <button
                      type="button"
                      onClick={() => {
                        setToolsMenuOpen(false);
                        setStyleMgr({});
                      }}
                      className="flex w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-left transition-colors hover:bg-accent"
                    >
                      <Palette className="h-3.5 w-3.5 text-primary" />
                      <span>{t("styleMgr.manage")}</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setToolsMenuOpen(false);
                        setHistoryOpen(true);
                        void refreshHistory();
                      }}
                      className="flex w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-left transition-colors hover:bg-accent"
                    >
                      <History className="h-3.5 w-3.5 text-muted-foreground" />
                      <span>{t("curator.history")}</span>
                    </button>
                    <div className="my-1 h-px bg-border/70" />
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => {
                        setToolsMenuOpen(false);
                        handleExportCsv();
                      }}
                      className="flex w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-left transition-colors hover:bg-accent disabled:opacity-50"
                    >
                      <Download className="h-3.5 w-3.5 text-muted-foreground" />
                      <span>{t("curator.exportCsv")}</span>
                    </button>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => {
                        setToolsMenuOpen(false);
                        csvInputRef.current?.click();
                      }}
                      className="flex w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-left transition-colors hover:bg-accent disabled:opacity-50"
                    >
                      <Upload className="h-3.5 w-3.5 text-muted-foreground" />
                      <span>{t("curator.importCsv")}</span>
                    </button>
                  </div>
                )}

                {historyOpen && (
                  <div
                    data-history-popover
                    className="absolute right-0 top-[calc(100%+6px)] z-40 w-[360px] rounded-xl border border-border bg-popover p-2 text-popover-foreground shadow-xl"
                  >
                    <div className="flex items-center justify-between px-2 pb-1.5 pt-0.5 text-[12px] font-medium text-muted-foreground">
                      <span>{t("curator.historyTitle")}</span>
                      <button
                        type="button"
                        onClick={() => setHistoryOpen(false)}
                        className="rounded p-0.5 hover:bg-accent hover:text-foreground"
                      >
                        <X className="h-3.5 w-3.5" />
                      </button>
                    </div>
                    <div className="max-h-[300px] overflow-auto">
                      {history.length === 0 ? (
                        <div className="px-2 py-6 text-center text-[12px] text-muted-foreground">
                          {t("curator.historyEmpty")}
                        </div>
                      ) : (
                        history.map((h) => (
                          <div
                            key={h.id}
                            className={cn(
                              "rounded-lg px-2 py-1.5 text-[12px] leading-5 hover:bg-accent/40",
                              h.undone && "opacity-50 line-through"
                            )}
                          >
                            <div className="flex items-center justify-between gap-2">
                              <span className="truncate font-medium text-foreground">
                                {h.action}
                              </span>
                              <span className="shrink-0 font-mono text-[11px] tabular-nums text-muted-foreground">
                                {new Date(h.createdAt * 1000).toLocaleString(undefined, {
                                  month: "2-digit",
                                  day: "2-digit",
                                  hour: "2-digit",
                                  minute: "2-digit",
                                })}
                              </span>
                            </div>
                            <div className="flex items-center gap-1.5 text-[11px] text-muted-foreground">
                              <span className="shrink-0">
                                {t("curator.historyFonts", { count: h.fontCount })}
                              </span>
                              {h.actor && <span className="shrink-0">· {h.actor}</span>}
                              <span className="truncate">· {h.sampleNames.join("、")}</span>
                            </div>
                          </div>
                        ))
                      )}
                    </div>
                  </div>
                )}
              </div>
            </div>
          </div>
        </DialogHeader>

        {/* Compact Primary Toolbar + Collapsible Filter Drawer */}
        <div className="shrink-0 border-b border-border bg-card/30">
          <div className="flex flex-wrap items-center gap-2 px-4 py-2">
            {/* Core status tabs + folded secondary views */}
            <div className="flex items-center gap-0.5 rounded-lg border border-border bg-muted/40 p-0.5">
              {primaryTabs.map((tab) => (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setStatusTab(tab.id)}
                  className={cn(
                    "inline-flex h-7 shrink-0 items-center gap-1 rounded-md px-2.5 text-[11.5px] transition-colors",
                    statusTab === tab.id
                      ? "bg-background font-medium text-foreground shadow-sm"
                      : "text-muted-foreground hover:text-foreground"
                  )}
                >
                  <span>{tab.label}</span>
                  <span
                    className={cn(
                      "rounded px-1 font-mono text-[10px] tabular-nums",
                      statusTab === tab.id
                        ? "bg-primary/15 text-primary"
                        : "text-muted-foreground/80"
                    )}
                  >
                    {tab.count}
                  </span>
                </button>
              ))}
              <div className="relative" data-more-views>
                <button
                  type="button"
                  onClick={() => setMoreViewsOpen((v) => !v)}
                  className={cn(
                    "inline-flex h-7 shrink-0 items-center gap-1 rounded-md px-2 text-[11.5px] transition-colors",
                    activeSecondaryTab
                      ? "bg-background font-medium text-foreground shadow-sm"
                      : "text-muted-foreground hover:text-foreground"
                  )}
                >
                  <span>
                    {activeSecondaryTab ? activeSecondaryTab.label : t("curator.moreViews")}
                  </span>
                  {activeSecondaryTab ? (
                    <span className="rounded bg-primary/15 px-1 font-mono text-[10px] tabular-nums text-primary">
                      {activeSecondaryTab.count}
                    </span>
                  ) : (
                    secondaryAlertCount > 0 && (
                      <span
                        className="h-1.5 w-1.5 rounded-full bg-amber-500"
                        title={`${t("curator.tabConflict")} / ${t("curator.tabExpiring")}: ${secondaryAlertCount}`}
                      />
                    )
                  )}
                  <ChevronDown className="h-3 w-3 opacity-70" />
                </button>
                {moreViewsOpen && (
                  <div className="absolute left-0 top-[calc(100%+6px)] z-40 w-48 rounded-xl border border-border bg-popover p-1 text-[12px] text-popover-foreground shadow-xl">
                    {secondaryTabs.map((tab) => (
                      <button
                        key={tab.id}
                        type="button"
                        onClick={() => {
                          setStatusTab(tab.id);
                          setMoreViewsOpen(false);
                        }}
                        className={cn(
                          "flex w-full items-center justify-between rounded-md px-2.5 py-1.5 text-left transition-colors hover:bg-accent",
                          statusTab === tab.id && "bg-primary/10 font-medium text-primary"
                        )}
                      >
                        <span className="truncate">{tab.label}</span>
                        <span
                          className={cn(
                            "rounded px-1.5 py-0.5 font-mono text-[10.5px] tabular-nums",
                            tab.alert && tab.count > 0
                              ? "bg-amber-500/15 text-amber-600 dark:text-amber-400"
                              : "bg-muted text-muted-foreground"
                          )}
                        >
                          {tab.count}
                        </span>
                      </button>
                    ))}
                  </div>
                )}
              </div>
            </div>

            {/* Search */}
            <div className="relative min-w-[170px] flex-1">
              <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder={t("curator.searchPlaceholder")}
                className="h-8 w-full rounded-lg border border-border bg-background pl-8 pr-7 text-xs text-foreground placeholder:text-muted-foreground/70 focus:border-primary focus:outline-none"
              />
              {searchQuery && (
                <button
                  type="button"
                  onClick={() => setSearchQuery("")}
                  className="absolute right-2 top-1/2 -translate-y-1/2 rounded p-0.5 text-muted-foreground hover:bg-accent hover:text-foreground"
                >
                  <X className="h-3 w-3" />
                </button>
              )}
            </div>

            {statusTab === "ai" && highAiRows.length > 0 && (
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={busy}
                title={t("curator.acceptHighAiTitle")}
                onClick={() => {
                  const ids = highAiRows.flatMap((r) => r.fontIds);
                  const n = highAiRows.length;
                  void runCurate({ fontIds: ids, licenseSource: "manual" }, { silent: true }).then(
                    () =>
                      showToast(t("curator.acceptHighAiDone", { count: n }), {
                        label: t("curator.undoShort"),
                        run: () => undoRef.current(),
                      })
                  );
                }}
                className="h-8 shrink-0 gap-1.5 px-2.5 text-xs"
              >
                <CheckCircle2 className="h-3.5 w-3.5 text-emerald-500" />
                <span>{t("curator.acceptHighAi", { count: highAiRows.length })}</span>
              </Button>
            )}

            {/* Collapsible Filter Toggle */}
            <button
              type="button"
              onClick={() => setFiltersOpen((v) => !v)}
              className={cn(
                "inline-flex h-8 shrink-0 items-center gap-1.5 rounded-lg border px-2.5 text-xs transition-colors",
                filtersOpen || attrFilterActive
                  ? "border-primary/45 bg-primary/10 font-medium text-primary"
                  : "border-border bg-background text-muted-foreground hover:text-foreground"
              )}
            >
              <Filter className="h-3.5 w-3.5" />
              <span>{t("curator.filterLabel")}</span>
              {activeFilterCount > 0 && (
                <span className="rounded bg-primary/20 px-1 font-mono text-[10.5px] tabular-nums">
                  {activeFilterCount}
                </span>
              )}
              <ChevronDown
                className={cn("h-3 w-3 transition-transform", filtersOpen && "rotate-180")}
              />
            </button>

            {/* Columns visibility toggle */}
            <button
              ref={colBtnRef}
              type="button"
              data-col-menu
              onClick={openColMenuFromBtn}
              title={t("curator.colMenuTitle")}
              className={cn(
                "inline-flex h-8 shrink-0 items-center gap-1.5 rounded-lg border px-2.5 text-xs transition-colors",
                colMenu
                  ? "border-primary/45 bg-primary/10 text-primary"
                  : "border-border bg-background text-muted-foreground hover:text-foreground"
              )}
            >
              <Columns3 className="h-3.5 w-3.5" />
              {!compactHeader && <span>{t("curator.columnsBtn")}</span>}
            </button>

            {/* Cross-page select all (only when list spans multiple pages) */}
            {filteredRows.length > pageRows.length && (
              <Button
                type="button"
                size="sm"
                variant="ghost"
                onClick={() =>
                  setSelectedKeys(new Set(filteredRows.map((r) => r.familyKey)))
                }
                className="h-8 shrink-0 px-2.5 text-xs text-muted-foreground hover:text-foreground"
              >
                {t("curator.selectFilteredShort", { count: filteredRows.length })}
              </Button>
            )}
          </div>

          {/* Active filter chips when drawer is collapsed */}
          {!filtersOpen && activeFilterChips.length > 0 && (
            <div className="flex flex-wrap items-center gap-1.5 border-t border-border/50 bg-muted/20 px-4 py-1.5 text-[11px]">
              {activeFilterChips.map((chip) => (
                <span
                  key={chip.key}
                  className="inline-flex items-center gap-1 rounded-md border border-primary/30 bg-primary/10 px-2 py-0.5 text-primary"
                >
                  <span>{chip.label}</span>
                  <button
                    type="button"
                    onClick={chip.clear}
                    className="rounded hover:bg-primary/20"
                  >
                    <X className="h-3 w-3" />
                  </button>
                </span>
              ))}
              <button
                type="button"
                onClick={() => {
                  setAttrFilter(EMPTY_ATTR_FILTER);
                  setFolderFilter("all");
                }}
                className="ml-1 inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-muted-foreground hover:bg-accent hover:text-foreground"
              >
                <RotateCcw className="h-3 w-3" />
                {t("curator.filterClear")}
              </button>
            </div>
          )}

          {/* Collapsible Filter Drawer */}
          {filtersOpen && (
            <div className="flex flex-wrap items-center gap-1.5 border-t border-border/60 bg-muted/25 px-4 py-2">
              <select
                value={attrFilter.tier}
                onChange={(e) => setAttrFilter((f) => ({ ...f, tier: e.target.value }))}
                className={filterSelectCls(attrFilter.tier !== "all")}
              >
                <option value="all">{t("curator.filterTierAll")}</option>
                {TIER_FILTER_VALUES.map((v) => (
                  <option key={v} value={v}>
                    {t(TIER_LABEL_KEYS[v])} · {attrCounts.tier.get(v) || 0}
                  </option>
                ))}
              </select>
              <select
                value={attrFilter.source}
                onChange={(e) => setAttrFilter((f) => ({ ...f, source: e.target.value }))}
                className={filterSelectCls(attrFilter.source !== "all")}
              >
                <option value="all">{t("curator.filterSourceAll")}</option>
                {SOURCE_FILTER_VALUES.map((v) => (
                  <option key={v} value={v}>
                    {sourceBadge(v).label} · {attrCounts.source.get(v) || 0}
                  </option>
                ))}
              </select>
              <select
                value={attrFilter.style}
                onChange={(e) => setAttrFilter((f) => ({ ...f, style: e.target.value }))}
                className={filterSelectCls(attrFilter.style !== "all")}
              >
                <option value="all">{t("curator.filterStyleAll")}</option>
                <option value="none">
                  {t("filter.styleUnclassified")} · {attrCounts.style.get("none") || 0}
                </option>
                {styleOptions
                  .filter((v) => attrCounts.style.has(v) || attrFilter.style === v)
                  .map((v) => (
                    <option key={v} value={v}>
                      {styleLabel(v, t)} · {attrCounts.style.get(v) || 0}
                    </option>
                  ))}
              </select>
              <select
                value={attrFilter.script}
                onChange={(e) => setAttrFilter((f) => ({ ...f, script: e.target.value }))}
                className={filterSelectCls(attrFilter.script !== "all")}
              >
                <option value="all">{t("curator.filterScriptAll")}</option>
                {SCRIPT_CATEGORIES.map((sc) => (
                  <option key={sc} value={sc}>
                    {t(SCRIPT_LABEL_KEYS[sc])} · {attrCounts.script.get(sc) || 0}
                  </option>
                ))}
              </select>
              <select
                value={attrFilter.brand}
                onChange={(e) => setAttrFilter((f) => ({ ...f, brand: e.target.value }))}
                className={filterSelectCls(attrFilter.brand !== "all")}
              >
                <option value="all">{t("curator.filterBrandAll")}</option>
                {BRAND_CATEGORIES.filter(
                  (v) => attrCounts.brand.has(v) || attrFilter.brand === v
                ).map((v) => (
                  <option key={v} value={v}>
                    {t(BRAND_LABEL_KEYS[v])} · {attrCounts.brand.get(v) || 0}
                  </option>
                ))}
              </select>
              <select
                value={folderFilter}
                onChange={(e) => setFolderFilter(e.target.value)}
                title={t("curator.folderCountHint")}
                className={cn(filterSelectCls(folderFilter !== "all"), "max-w-[200px]")}
              >
                <option value="all">{t("curator.allFolders")}</option>
                <option value="system">
                  {t("curator.systemFonts")} ·{" "}
                  {t("curator.familyCount", { count: folderCounts.system })}
                </option>
                {folders.map((f) => (
                  <React.Fragment key={f.id}>
                    <option value={f.id}>
                      {f.name}
                      {f.metadataOnly ? ` [${t("folderCurate.metadataOnlyBadge")}]` : ""} ·{" "}
                      {t("curator.familyCount", { count: folderCounts.byId.get(f.id) || 0 })}
                    </option>
                    {(f.subfolders || []).map((sub) => (
                      <option key={`sub:${sub.path}`} value={`sub:${sub.path}`}>
                        {`└ ${sub.name}`} ·{" "}
                        {t("curator.familyCount", { count: folderCounts.bySub.get(sub.path) || 0 })}
                      </option>
                    ))}
                  </React.Fragment>
                ))}
              </select>
              {attrFilterActive && (
                <button
                  type="button"
                  onClick={() => {
                    setAttrFilter(EMPTY_ATTR_FILTER);
                    setFolderFilter("all");
                  }}
                  className="inline-flex h-7 items-center gap-1 rounded-md px-2 text-[11.5px] text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
                >
                  <RotateCcw className="h-3 w-3" />
                  {t("curator.filterClear")}
                </button>
              )}
              <span className="ml-auto text-[11.5px] tabular-nums text-muted-foreground">
                {t("curator.filterMatched", { count: filteredRows.length, total: tabRows.length })}
              </span>
            </div>
          )}
        </div>

        {/* Bulk Action Bar */}
        {selectedKeys.size > 0 && (
          <div className="flex shrink-0 flex-nowrap items-center gap-2 overflow-x-auto whitespace-nowrap border-b border-primary/25 bg-primary/[0.06] px-5 py-2 text-xs [scrollbar-width:thin] [&>*]:shrink-0">
            <span className="inline-flex h-8 items-center rounded-lg bg-primary/15 px-2.5 font-medium text-primary tabular-nums">
              {t("curator.selectedFamilies", { count: selectedRows.length })}
            </span>
            {hiddenSelectedCount > 0 && (
              <span className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-amber-500/40 bg-amber-500/10 pl-2.5 pr-1 text-[12px] text-amber-700 dark:text-amber-300">
                <AlertTriangle className="h-3.5 w-3.5" />
                <span>{t("curator.hiddenSelected", { count: hiddenSelectedCount })}</span>
                <button
                  type="button"
                  onClick={() => {
                    const visible = new Set(filteredRows.map((r) => r.familyKey));
                    setSelectedKeys(
                      (prev) => new Set(Array.from(prev).filter((k) => visible.has(k)))
                    );
                  }}
                  className="h-6 rounded-md px-2 font-medium hover:bg-amber-500/15"
                >
                  {t("curator.keepVisibleOnly")}
                </button>
              </span>
            )}
            {divider}

            <select
              value=""
              disabled={busy}
              onChange={(e) => {
                if (!e.target.value) return;
                void runCurate({
                  fontIds: selectedFontIds,
                  licenseTier: e.target.value,
                  licenseSource: "manual",
                });
              }}
              className={bulkSelectCls}
            >
              <option value="">{t("curator.bulkLicense")}</option>
              <option value="open_source">{t("license.openSource")}</option>
              <option value="free_commercial">{t("license.freeCommercial")}</option>
              <option value="purchased">{t("license.purchased")}</option>
              <option value="system">{t("license.system")}</option>
              <option value="commercial_check">{t("license.check")}</option>
              <option value="restricted">{t("license.restricted")}</option>
            </select>
            <select
              value=""
              disabled={busy}
              onChange={(e) => {
                if (!e.target.value) return;
                if (e.target.value === NEW_STYLE_OPTION) {
                  setStyleMgr({ fontIds: selectedFontIds, families: selectedRows.length });
                  return;
                }
                if (e.target.value === CLEAR_STYLE_OPTION) {
                  void runCurate({ fontIds: selectedFontIds, clearStyleOverride: true });
                  return;
                }
                void runCurate({ fontIds: selectedFontIds, styleOverride: e.target.value });
              }}
              className={bulkSelectCls}
            >
              <option value="">{t("curator.bulkStyle")}</option>
              {styleOptions.map((s) => (
                <option key={s} value={s}>
                  {styleLabel(s, t)}
                </option>
              ))}
              <option value={CLEAR_STYLE_OPTION}>{t("curator.clearStyle")}</option>
              <option value={NEW_STYLE_OPTION}>{t("styleMgr.newOption")}</option>
            </select>
            <select
              value=""
              disabled={busy}
              onChange={(e) => {
                const v = e.target.value;
                if (!v) return;
                if (v === "__auto__") {
                  void runCurate({ fontIds: selectedFontIds, clearScriptOverride: true });
                } else {
                  void runCurate({ fontIds: selectedFontIds, scriptOverride: v });
                }
              }}
              className={bulkSelectCls}
            >
              <option value="">{t("curator.bulkScript")}</option>
              <option value="__auto__">{t("detail.autoValue")}</option>
              {SCRIPT_CATEGORIES.map((sc) => (
                <option key={sc} value={sc}>
                  {t(SCRIPT_LABEL_KEYS[sc])}
                </option>
              ))}
              <option value="zh_hans,zh_hant">
                {t("filter.scriptZhHans")} / {t("filter.scriptZhHant")}
              </option>
            </select>
            <select
              value=""
              disabled={busy}
              onChange={(e) => {
                if (!e.target.value) return;
                void runCurate({ fontIds: selectedFontIds, brandOverride: e.target.value });
              }}
              className={bulkSelectCls}
            >
              <option value="">{t("curator.bulkBrand")}</option>
              {BRAND_CATEGORIES.map((b) => (
                <option key={b} value={b}>
                  {t(BRAND_LABEL_KEYS[b])}
                </option>
              ))}
            </select>
            {divider}

            <div className="flex items-center">
              <input
                type="text"
                value={bulkTagsInput}
                onChange={(e) => setBulkTagsInput(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && bulkTagsInput.trim()) {
                    e.preventDefault();
                    addBulkTags();
                  }
                }}
                placeholder={t("curator.bulkTagPlaceholder")}
                className="h-8 w-40 rounded-l-lg border border-r-0 border-border bg-background px-2.5 text-[12px] focus:border-primary focus:outline-none"
              />
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={busy || !bulkTagsInput.trim()}
                onClick={addBulkTags}
                className="h-8 rounded-l-none px-2.5 text-[12px]"
              >
                {t("curator.bulkAddTag")}
              </Button>
            </div>
            {divider}

            <Button
              type="button"
              size="sm"
              disabled={busy}
              onClick={() =>
                void runCurate({ fontIds: selectedFontIds, licenseSource: "manual" })
              }
              className="h-8 gap-1.5 px-3 text-[12px]"
            >
              <CheckCircle2 className="h-3.5 w-3.5" />
              <span>{t("curator.bulkVerify")}</span>
            </Button>
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={busy}
              onClick={() => onAiCheckFonts(selectedRows.map((r) => r.representative))}
              className="h-8 gap-1.5 px-3 text-[12px]"
            >
              <Sparkles className="h-3.5 w-3.5 text-primary" />
              <span>{t("curator.bulkAi")}</span>
            </Button>
            {divider}

            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={busy || syncing || !cloudReady}
              title={cloudReady ? undefined : t("curator.cloudNotReady")}
              onClick={() => void handleSyncRows(selectedRows)}
              className="h-8 gap-1.5 px-3 text-[12px]"
            >
              {syncing ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <CloudUpload className="h-3.5 w-3.5 text-sky-500" />
              )}
              <span>{t("curator.bulkSync")}</span>
            </Button>
            <button
              ref={moreBtnRef}
              type="button"
              data-bulk-more
              disabled={busy}
              onClick={toggleMoreMenu}
              aria-expanded={moreMenu !== null}
              title={t("curator.bulkMore")}
              className={`inline-flex h-8 items-center gap-1 rounded-lg border px-2.5 text-[12px] transition-colors disabled:opacity-50 ${
                moreMenu
                  ? "border-primary/45 bg-primary/10 text-primary"
                  : "border-border bg-background text-muted-foreground hover:text-foreground"
              }`}
            >
              <MoreHorizontal className="h-3.5 w-3.5" />
              <span>{t("curator.bulkMore")}</span>
              {selectedSyncedCount > 0 && (
                <span className="rounded bg-rose-500/15 px-1 font-mono text-[10.5px] tabular-nums text-rose-600 dark:text-rose-400">
                  {selectedSyncedCount}
                </span>
              )}
            </button>

            <button
              type="button"
              onClick={() => setSelectedKeys(new Set())}
              title={`${t("curator.clearSelection")} (Esc)`}
              aria-label={t("curator.clearSelection")}
              className="ml-auto inline-flex h-8 w-8 items-center justify-center rounded-lg text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        )}

        {/* Table */}
        <div
          ref={(el) => {
            tableBoxRef.current = el;
            setTableBoxEl(el);
          }}
          onScroll={() => setLoupeTarget(null)}
          className="mx-4 my-2.5 min-h-0 flex-1 overflow-auto rounded-xl border border-border bg-card/40"
        >
          {pageRows.length === 0 ? (
            <div className="flex h-full items-center justify-center text-xs text-muted-foreground">
              {t("curator.empty")}
            </div>
          ) : (
            <table
              className="w-full table-fixed border-collapse text-left text-xs"
              style={{ minWidth: tableMinWidth }}
            >
              <colgroup>
                <col style={{ width: CHECKBOX_COL_WIDTH }} />
                {/* Family takes the spare width; its stored width is a minimum. */}
                <col />
                {showSourceCol && <col style={{ width: colWidths.source }} />}
                {colShown("cloud") && <col style={{ width: colWidths.cloud }} />}
                {colShown("license") && <col style={{ width: colWidths.license }} />}
                {colShown("style") && <col style={{ width: colWidths.style }} />}
                {colShown("script") && <col style={{ width: colWidths.script }} />}
                {colShown("brand") && <col style={{ width: colWidths.brand }} />}
                {showTagsCol && <col style={{ width: colWidths.tags }} />}
                {showNoteCol && <col style={{ width: colWidths.note }} />}
                {colShown("action") && <col style={{ width: colWidths.action }} />}
              </colgroup>
              <thead
                onContextMenu={openColMenu}
                title={t("curator.colMenuHint")}
                className="group/head sticky top-0 z-10 bg-card text-[11.5px] text-muted-foreground shadow-[0_1px_0_hsl(var(--border))]"
              >
                <tr className="h-9">
                  <th className="px-2.5 text-center align-middle">
                    <input
                      type="checkbox"
                      ref={(el) => {
                        if (el) el.indeterminate = somePageSelected;
                      }}
                      checked={allPageSelected}
                      onChange={(e) => {
                        const next = new Set(selectedKeys);
                        if (e.target.checked) {
                          for (const r of pageRows) next.add(r.familyKey);
                        } else {
                          for (const r of pageRows) next.delete(r.familyKey);
                        }
                        setSelectedKeys(next);
                      }}
                    />
                  </th>
                  <th className={headCls}>
                    <SortHeader
                      label={t("curator.colFamily")}
                      active={sortBy.key === "name"}
                      desc={sortBy.desc}
                      onClick={() => toggleSort("name")}
                    />
                    {resizeHandle("family")}
                  </th>
                  {showSourceCol && (
                    <th className={headCls}>
                      <SortHeader
                        label={t("curator.colSource")}
                        active={sortBy.key === "source"}
                        desc={sortBy.desc}
                        onClick={() => toggleSort("source")}
                      />
                      {resizeHandle("source")}
                    </th>
                  )}
                  {colShown("cloud") && (
                    <th className={headCls}>
                      <span className="block truncate">{t("curator.colCloud")}</span>
                      {resizeHandle("cloud")}
                    </th>
                  )}
                  {colShown("license") && (
                    <th className={headCls}>
                      <SortHeader
                        label={t("curator.colLicense")}
                        active={sortBy.key === "license"}
                        desc={sortBy.desc}
                        onClick={() => toggleSort("license")}
                      />
                      {resizeHandle("license")}
                    </th>
                  )}
                  {colShown("style") && (
                    <th className={headCls}>
                      <SortHeader
                        label={t("curator.colStyle")}
                        active={sortBy.key === "style"}
                        desc={sortBy.desc}
                        onClick={() => toggleSort("style")}
                      />
                      {resizeHandle("style")}
                    </th>
                  )}
                  {colShown("script") && (
                    <th className={headCls}>
                      <SortHeader
                        label={t("curator.colScript")}
                        active={sortBy.key === "script"}
                        desc={sortBy.desc}
                        onClick={() => toggleSort("script")}
                      />
                      {resizeHandle("script")}
                    </th>
                  )}
                  {colShown("brand") && (
                    <th className={headCls}>
                      <SortHeader
                        label={t("curator.colBrand")}
                        active={sortBy.key === "brand"}
                        desc={sortBy.desc}
                        onClick={() => toggleSort("brand")}
                      />
                      {resizeHandle("brand")}
                    </th>
                  )}
                  {showTagsCol && (
                    <th className={headCls}>
                      <span className="block truncate">
                        {[
                          colShown("tags") ? t("curator.colTags") : null,
                          noteInTagsCol ? t("curator.colNote") : null,
                        ]
                          .filter(Boolean)
                          .join(" / ")}
                      </span>
                      {resizeHandle("tags")}
                    </th>
                  )}
                  {showNoteCol && (
                    <th className={headCls}>
                      <span className="block truncate">{t("curator.colNote")}</span>
                      {resizeHandle("note")}
                    </th>
                  )}
                  {colShown("action") && (
                    <th className={cn(headCls, "text-right")}>
                      <span className="block truncate">{t("curator.colAction")}</span>
                      {resizeHandle("action")}
                    </th>
                  )}
                </tr>
              </thead>
              <tbody className="divide-y divide-border/60">
                {pageRows.map((row) => {
                  const checked = selectedKeys.has(row.familyKey);
                  const isActive = activeKey === row.familyKey;
                  const baseBadge = sourceBadge(row.licenseSource);
                  const srcBadge = row.aiConfidence
                    ? {
                        ...baseBadge,
                        label: `${baseBadge.label}·${CONFIDENCE_LABEL[row.aiConfidence]}`,
                      }
                    : baseBadge;
                  const expiry = expiryState(row.expiresAt);
                  const evidence = evidenceMap.get(row.familyKey) || null;
                  const cBadge = cloudBadge(row);
                  const verified = row.licenseSource === "manual";
                  const noteInput = (
                    <input
                      key={`note:${row.familyKey}-${row.licenseNote}`}
                      defaultValue={row.licenseNote}
                      onBlur={(e) => {
                        const val = e.target.value.trim();
                        if (val !== row.licenseNote) {
                          void runCurate({
                            fontIds: row.fontIds,
                            licenseNote: val || null,
                            clearLicenseNote: !val,
                          });
                        }
                      }}
                      onKeyDown={(e) => {
                        if (e.key === "Enter") (e.target as HTMLInputElement).blur();
                      }}
                      placeholder={t("curator.notePlaceholder")}
                      className={cn(cellInputCls, compactTable && "h-7")}
                    />
                  );
                  return (
                    <tr
                      key={row.familyKey}
                      data-family-key={row.familyKey}
                      onMouseDown={(e) => {
                        if (e.shiftKey) e.preventDefault();
                      }}
                      onClick={(e) => handleRowClick(row, e)}
                      onContextMenu={(e) => openRowMenu(row, e)}
                      className={cn(
                        "group/row h-[48px] transition-colors hover:bg-accent/35",
                        checked && "bg-primary/[0.07] hover:bg-primary/10",
                        isActive && "shadow-[inset_3px_0_0_hsl(var(--primary))]"
                      )}
                    >
                      <td className="px-2.5 text-center align-middle">
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={() => {}}
                          onClick={(e) => handleCheckboxClick(row, e)}
                        />
                      </td>

                      <td className="px-3 py-1.5 align-middle">
                        <div
                          className="min-w-0"
                          title={
                            loupeEnabled
                              ? undefined
                              : [
                                  row.familyEn && row.familyEn !== row.displayName
                                    ? `${row.displayName} (${row.familyEn})`
                                    : row.displayName,
                                  [
                                    t("curator.weightsCount", { count: row.weightCount }),
                                    row.folderLabel,
                                    t(BRAND_LABEL_KEYS[row.brand as keyof typeof BRAND_LABEL_KEYS] || "brand.other"),
                                    srcBadge.label,
                                  ]
                                    .filter(Boolean)
                                    .join(" · "),
                                  row.tags.length > 0 ? `# ${row.tags.join(", ")}` : "",
                                  row.licenseNote,
                                  row.copyright,
                                ]
                                  .filter(Boolean)
                                  .join("\n")
                          }
                        >
                          <div className="flex min-w-0 items-center gap-1.5">
                            <CuratorFamilyPreviewName
                              font={row.representative}
                              text={row.displayName}
                              apiBaseUrl={apiBaseUrl}
                              loupeEnabled={loupeEnabled}
                              onLoupeChange={setLoupeTarget}
                            />
                            {!colShown("cloud") && row.syncedCount > 0 && (
                              <span
                                title={cBadge.label}
                                className="inline-flex shrink-0 items-center text-sky-500/85"
                              >
                                <CloudUpload className="h-3.5 w-3.5" />
                              </span>
                            )}
                            {row.isMetadataOnly && (
                              <span
                                title={t("folderCurate.metadataOnlyBadge")}
                                className="inline-flex shrink-0 items-center text-amber-600 dark:text-amber-400"
                              >
                                <Fingerprint className="h-3.5 w-3.5" />
                              </span>
                            )}
                            {evidence && (
                              <span
                                title={t("curator.hasEvidence")}
                                className="inline-flex shrink-0 items-center text-emerald-600 dark:text-emerald-400"
                              >
                                <FileCheck2 className="h-3.5 w-3.5" />
                              </span>
                            )}
                            {!showNoteCol && !noteInTagsCol && row.licenseNote && (
                              <span
                                title={row.licenseNote}
                                className="inline-flex shrink-0 items-center text-muted-foreground/70"
                              >
                                <MessageSquare className="h-3 w-3" />
                              </span>
                            )}
                            {!showSourceCol && (
                              <span
                                className={cn(
                                  "shrink-0 rounded border px-1.5 py-px text-[10px] font-medium opacity-0 transition-opacity group-hover/row:opacity-100",
                                  srcBadge.cls
                                )}
                              >
                                {srcBadge.label}
                              </span>
                            )}
                          </div>
                          {(expiry || row.conflicts.length > 0) && (
                            <div className="mt-0.5 flex min-w-0 items-center gap-1.5 text-[11px] text-muted-foreground">
                              {expiry && (
                                <span
                                  title={t("expiry.on", { date: (row.expiresAt || "").slice(0, 10) })}
                                  className={cn(
                                    "shrink-0 rounded px-1.5 py-px text-[10.5px] font-medium",
                                    expiry === "expired"
                                      ? "bg-rose-500/15 text-rose-600 dark:text-rose-400"
                                      : "bg-amber-500/15 text-amber-700 dark:text-amber-300"
                                  )}
                                >
                                  {t(expiry === "expired" ? "expiry.expired" : "expiry.soon")}
                                </span>
                              )}
                              {row.conflicts.map((c) => {
                                const fixTier = conflictFixTier(c, row.licenseTier);
                                return (
                                  <button
                                    key={c}
                                    type="button"
                                    disabled={busy || !fixTier}
                                    title={`${t(`conflict.${c}Hint`)}${
                                      fixTier
                                        ? `\n${t("conflict.fixTo", { tier: t(TIER_LABEL_KEYS[fixTier]) })}`
                                        : ""
                                    }`}
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      if (!fixTier) return;
                                      void runCurate({
                                        fontIds: row.fontIds,
                                        licenseTier: fixTier,
                                        licenseSource: "manual",
                                      });
                                    }}
                                    className="inline-flex shrink-0 items-center gap-0.5 rounded bg-amber-500/15 px-1.5 py-px text-[10.5px] font-medium text-amber-700 transition-colors hover:bg-amber-500/30 disabled:cursor-default disabled:hover:bg-amber-500/15 dark:text-amber-300"
                                  >
                                    <AlertTriangle className="h-2.5 w-2.5" />
                                    {t(`conflict.${c}`)}
                                    {fixTier && (
                                      <span className="ml-0.5 opacity-75">
                                        → {t(TIER_LABEL_KEYS[fixTier])}
                                      </span>
                                    )}
                                  </button>
                                );
                              })}
                            </div>
                          )}
                        </div>
                      </td>

                      {showSourceCol && (
                        <td className="px-3 align-middle">
                          <span
                            className={cn(
                              "inline-flex h-6 max-w-full items-center truncate rounded-md border px-2 text-[11px] font-medium whitespace-nowrap",
                              srcBadge.cls
                            )}
                          >
                            {srcBadge.label}
                          </span>
                        </td>
                      )}

                      {colShown("cloud") && (
                        <td className="px-3 align-middle">
                          <span
                            className={cn(
                              "inline-flex h-6 max-w-full items-center gap-1 truncate rounded-md border px-2 text-[11px] font-medium whitespace-nowrap",
                              cBadge.cls
                            )}
                          >
                            {cBadge.icon}
                            <span className="truncate">{cBadge.label}</span>
                          </span>
                        </td>
                      )}

                      {colShown("license") && (
                      <td className="px-3 align-middle" onClick={(e) => e.stopPropagation()}>
                        <select
                          title={t(licenseHintKey(row.licenseTier))}
                          value={row.licenseTier}
                          onChange={(e) =>
                            void runCurate({
                              fontIds: row.fontIds,
                              licenseTier: e.target.value,
                              licenseSource: "manual",
                            })
                          }
                          className={cn(
                            "h-7 w-full rounded-md border px-1.5 text-[11.5px] font-medium transition-colors focus:outline-none focus:ring-2 focus:ring-primary/30",
                            TIER_SELECT_CLS[row.licenseTier] ||
                              "border-border bg-background text-foreground"
                          )}
                        >
                          <option value="open_source">{t("license.openSource")}</option>
                          <option value="free_commercial">{t("license.freeCommercial")}</option>
                          <option value="purchased">{t("license.purchased")}</option>
                          <option value="system">{t("license.system")}</option>
                          <option value="commercial_check">{t("license.check")}</option>
                          <option value="restricted">{t("license.restricted")}</option>
                        </select>
                      </td>
                      )}

                      {colShown("style") && (
                      <td className="px-3 align-middle" onClick={(e) => e.stopPropagation()}>
                        <select
                          value={row.style}
                          onChange={(e) => {
                            const val = e.target.value;
                            if (val === NEW_STYLE_OPTION) {
                              setStyleMgr({ fontIds: row.fontIds, families: 1 });
                              return;
                            }
                            if (!val) {
                              void runCurate({
                                fontIds: row.fontIds,
                                clearStyleOverride: true,
                              });
                              return;
                            }
                            void runCurate({ fontIds: row.fontIds, styleOverride: val });
                          }}
                          className={cn(
                            "h-7 w-full rounded-md border border-transparent bg-transparent px-1.5 text-[12px] transition-colors hover:border-border hover:bg-background/80 focus:border-primary focus:bg-background focus:outline-none",
                            row.styleOverridden
                              ? "font-medium text-foreground"
                              : "text-muted-foreground"
                          )}
                        >
                          <option value="">{t("filter.styleUnclassified")}</option>
                          {styleOptions.map((s) => (
                            <option key={s} value={s}>
                              {styleLabel(s, t)}
                            </option>
                          ))}
                          {row.style && !styleOptions.includes(row.style as never) && (
                            <option value={row.style}>{styleLabel(row.style, t)}</option>
                          )}
                          <option value={NEW_STYLE_OPTION}>{t("styleMgr.newOption")}</option>
                        </select>
                      </td>
                      )}

                      {colShown("script") && (
                      <td className="px-3 align-middle" onClick={(e) => e.stopPropagation()}>
                        <select
                          value={row.scriptOverridden ? row.script : ""}
                          title={formatScriptsLabel(row.scripts, t)}
                          onChange={(e) => {
                            const val = e.target.value;
                            if (!val) {
                              void runCurate({
                                fontIds: row.fontIds,
                                clearScriptOverride: true,
                              });
                            } else {
                              void runCurate({ fontIds: row.fontIds, scriptOverride: val });
                            }
                          }}
                          className={cn(
                            "h-7 w-full rounded-md border border-transparent bg-transparent px-1.5 text-[12px] transition-colors hover:border-border hover:bg-background/80 focus:border-primary focus:bg-background focus:outline-none",
                            row.scriptOverridden
                              ? "font-medium text-foreground"
                              : "text-muted-foreground"
                          )}
                        >
                          <option value="">
                            {row.scriptOverridden
                              ? t("detail.autoValue")
                              : formatScriptsLabel(row.scripts, t)}
                          </option>
                          {SCRIPT_CATEGORIES.map((sc) => (
                            <option key={sc} value={sc}>
                              {t(SCRIPT_LABEL_KEYS[sc])}
                            </option>
                          ))}
                          <option value="zh_hans,zh_hant">
                            {t("filter.scriptZhHans")} / {t("filter.scriptZhHant")}
                          </option>
                          {row.scriptOverridden &&
                            !SCRIPT_CATEGORIES.includes(row.script as ScriptValue) &&
                            row.script !== "zh_hans,zh_hant" && (
                              <option value={row.script}>
                                {formatScriptsLabel(row.scripts, t)}
                              </option>
                            )}
                        </select>
                      </td>
                      )}

                      {colShown("brand") && (
                      <td className="px-3 align-middle" onClick={(e) => e.stopPropagation()}>
                        <select
                          value={row.brand}
                          onChange={(e) =>
                            void runCurate({ fontIds: row.fontIds, brandOverride: e.target.value })
                          }
                          className={cn(
                            "h-7 w-full rounded-md border border-transparent bg-transparent px-1.5 text-[12px] transition-colors hover:border-border hover:bg-background/80 focus:border-primary focus:bg-background focus:outline-none",
                            row.brandOverridden
                              ? "font-medium text-foreground"
                              : "text-muted-foreground"
                          )}
                        >
                          {BRAND_CATEGORIES.map((b) => (
                            <option key={b} value={b}>
                              {t(BRAND_LABEL_KEYS[b])}
                            </option>
                          ))}
                        </select>
                      </td>
                      )}

                      {showTagsCol && (
                      <td className="px-3 align-middle" onClick={(e) => e.stopPropagation()}>
                        <div className="flex flex-col gap-1">
                          {colShown("tags") && (
                          <input
                            key={`tags:${row.familyKey}-${row.tags.join(",")}`}
                            defaultValue={row.tags.join(", ")}
                            onBlur={(e) => {
                              const nextTags = e.target.value
                                .split(/[,，]/)
                                .map((s) => s.trim())
                                .filter(Boolean);
                              if (nextTags.join(",") !== row.tags.join(",")) {
                                void runCurate({
                                  fontIds: row.fontIds,
                                  tags: nextTags,
                                  mergeTags: false,
                                });
                              }
                            }}
                            onKeyDown={(e) => {
                              if (e.key === "Enter") (e.target as HTMLInputElement).blur();
                            }}
                            placeholder={t("curator.tagsPlaceholder")}
                            className={cn(cellInputCls, noteInTagsCol && "h-7")}
                          />
                          )}
                          {noteInTagsCol && noteInput}
                        </div>
                      </td>
                      )}

                      {showNoteCol && (
                        <td className="px-3 align-middle" onClick={(e) => e.stopPropagation()}>
                          {noteInput}
                        </td>
                      )}

                      {colShown("action") && (
                      <td className="px-2.5 align-middle" onClick={(e) => e.stopPropagation()}>
                        <div className="relative flex items-center justify-end">
                          {/* Subtle resting status when not hovered */}
                          {!checked && !isActive && (
                            <div className="pointer-events-none flex items-center gap-1 pr-1 text-muted-foreground/50 transition-opacity group-hover/row:opacity-0 group-focus-within/row:opacity-0">
                              {verified ? (
                                <Check className="h-3.5 w-3.5 text-emerald-500/80" />
                              ) : (
                                <MoreHorizontal className="h-3.5 w-3.5" />
                              )}
                            </div>
                          )}
                          {/* Hover-reveal quick actions */}
                          <div
                            className={cn(
                              "flex items-center justify-end gap-0.5 transition-opacity",
                              checked || isActive
                                ? "opacity-100"
                                : "absolute right-0 opacity-0 group-hover/row:opacity-100 group-focus-within/row:opacity-100"
                            )}
                          >
                          <Button
                            type="button"
                            size="icon-sm"
                            variant="ghost"
                            disabled={busy}
                            title={t("curator.rowAiCheck")}
                            aria-label={t("curator.rowAiCheck")}
                            onClick={() => onAiCheckFonts([row.representative])}
                            className="h-7 w-7 text-primary hover:bg-primary/10"
                          >
                            <Sparkles className="h-3.5 w-3.5" />
                          </Button>
                          {onWebSearch && (
                            <Button
                              type="button"
                              size="icon-sm"
                              variant="ghost"
                              title={t("curator.rowSearchLicense")}
                              aria-label={t("curator.rowSearchLicense")}
                              onClick={(e) => onWebSearch(row.representative, "license", e)}
                              className="h-7 w-7 text-muted-foreground hover:text-foreground"
                            >
                              <Search className="h-3.5 w-3.5" />
                            </Button>
                          )}
                          <Button
                            type="button"
                            size="icon-sm"
                            variant="ghost"
                            title={t("curator.evidenceBtn")}
                            onClick={() =>
                              setEvidenceTarget({
                                familyKey: row.familyKey,
                                displayName: row.displayName,
                                fontIds: row.fontIds,
                                evidence,
                                expiresAt: row.expiresAt,
                              })
                            }
                            className={cn(
                              "h-7 w-7",
                              evidence
                                ? "text-emerald-600 dark:text-emerald-400"
                                : "text-muted-foreground"
                            )}
                          >
                            <FileCheck2 className="h-3.5 w-3.5" />
                          </Button>
                          <Button
                            type="button"
                            size="icon-sm"
                            variant="ghost"
                            disabled={busy}
                            title={verified ? t("curator.verifiedBtn") : t("curator.verifyBtn")}
                            onClick={() =>
                              void runCurate({
                                fontIds: row.fontIds,
                                licenseTier: row.licenseTier,
                                licenseSource: "manual",
                              })
                            }
                            className={cn(
                              "h-7 w-7",
                              verified
                                ? "bg-emerald-500/12 text-emerald-600 dark:text-emerald-400"
                                : "text-muted-foreground hover:bg-accent hover:text-foreground"
                            )}
                          >
                            <Check className="h-3.5 w-3.5" />
                          </Button>
                          {row.syncedCount > 0 ? (
                            <Button
                              type="button"
                              size="icon-sm"
                              variant="ghost"
                              disabled={busy || unsyncing || !cloudReady}
                              title={t("curator.rowUnsync")}
                              onClick={() => requestUnsync([row])}
                              className="h-7 w-7 text-rose-500 hover:bg-rose-500/10 hover:text-rose-600"
                            >
                              <CloudOff className="h-3.5 w-3.5" />
                            </Button>
                          ) : (
                            <Button
                              type="button"
                              size="icon-sm"
                              variant="ghost"
                              disabled={busy || syncing || !cloudReady || row.isMetadataOnly}
                              title={t("curator.rowSync")}
                              onClick={() => void handleSyncRows([row])}
                              className="h-7 w-7 text-sky-500 hover:bg-sky-500/10 hover:text-sky-600"
                            >
                              <CloudUpload className="h-3.5 w-3.5" />
                            </Button>
                          )}
                          </div>
                        </div>
                      </td>
                      )}
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )}
        </div>

        {(taskProgress || localProgress) && (
          <div className="shrink-0 border-t border-border px-5 py-2">
            <TaskProgressBar
              progress={taskProgress}
              local={taskProgress ? null : localProgress}
              cancelling={cancellingTask}
              onCancel={onCancelTask}
              className="bg-muted/40 shadow-none"
            />
          </div>
        )}

        {toast && (
          <div className="pointer-events-none relative z-30 h-0">
            <div
              role="status"
              className="pointer-events-auto absolute bottom-2 left-1/2 flex max-w-[90%] -translate-x-1/2 items-center gap-3 rounded-xl border border-border bg-popover px-3.5 py-2 text-[12px] text-popover-foreground shadow-popover-soft"
            >
              <span className="truncate">{toast.msg}</span>
              {toast.action && (
                <button
                  type="button"
                  onClick={() => {
                    toast.action?.run();
                    setToast(null);
                  }}
                  className="shrink-0 rounded-md px-2 py-0.5 font-medium text-primary hover:bg-primary/10"
                >
                  {toast.action.label}
                </button>
              )}
            </div>
          </div>
        )}

        {/* Footer: compact stats (details on hover) · pagination + publish pinned right */}
        <div className="flex shrink-0 items-center gap-4 border-t border-border bg-card/70 px-5 py-2.5 text-xs">
          <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-3 gap-y-1 text-[12px] tabular-nums">
            {preview ? (
              <>
                <span
                  className="whitespace-nowrap text-muted-foreground"
                  title={t("curator.previewFree", {
                    count: preview.freeDownloadableCount,
                    synced: preview.freeSyncedCount,
                  })}
                >
                  {t("curator.statFree")}{" "}
                  <b className="font-semibold text-emerald-600 dark:text-emerald-400">
                    {preview.freeDownloadableCount}
                  </b>
                  <span className="text-muted-foreground/70">
                    {" · "}
                    {t("curator.statSynced", { n: preview.freeSyncedCount })}
                  </span>
                </span>
                <span className="h-3 w-px shrink-0 bg-border" />
                <span
                  className="whitespace-nowrap text-muted-foreground"
                  title={t("curator.previewRegistry", {
                    total: preview.registryTotalFamilies,
                    nonComm: preview.registryNonCommercialFamilies,
                  })}
                >
                  {t("curator.statRegistry")}{" "}
                  <b className="font-semibold text-foreground">{preview.registryTotalFamilies}</b>
                  <span className="text-muted-foreground/70">
                    {" · "}
                    {t("curator.statNonComm", { n: preview.registryNonCommercialFamilies })}
                  </span>
                </span>
                <span className="h-3 w-px shrink-0 bg-border" />
                <span
                  className="whitespace-nowrap text-muted-foreground"
                  title={t("curator.previewPending", {
                    unverified: preview.unverifiedFamilies,
                    ai: preview.aiPendingFamilies,
                  })}
                >
                  {t("curator.statUnverified")}{" "}
                  <b className="font-semibold text-foreground">{preview.unverifiedFamilies}</b>
                  {preview.aiPendingFamilies > 0 && (
                    <span className="text-muted-foreground/70">
                      {" · "}
                      {t("curator.statAiPending", { n: preview.aiPendingFamilies })}
                    </span>
                  )}
                </span>
                {(preview.unpublishedChanges ?? 0) > 0 && (
                  <span
                    className="inline-flex h-6 items-center gap-1 whitespace-nowrap rounded-md border border-amber-500/40 bg-amber-500/10 px-2 text-[11.5px] font-medium text-amber-700 dark:text-amber-300"
                    title={
                      preview.lastRegistryPublishAt
                        ? t("curator.lastPublishedAt", {
                            time: new Date(preview.lastRegistryPublishAt * 1000).toLocaleString(),
                          })
                        : t("curator.neverPublished")
                    }
                  >
                    <AlertTriangle className="h-3 w-3" />
                    {t("curator.unpublishedChanges",{ count: preview.unpublishedChanges ?? 0 })}
                  </span>
                )}
              </>
            ) : (
              <span className="truncate text-amber-600 dark:text-amber-400">
                {t("curator.r2NotReadyHint")}
              </span>
            )}
            <span
              className="inline-flex h-6 w-6 shrink-0 cursor-help items-center justify-center rounded-md text-muted-foreground/70 hover:bg-muted hover:text-foreground"
              title={t("curator.shortcutsHint")}
              aria-label={t("curator.shortcutsHint")}
            >
              <Keyboard className="h-3.5 w-3.5" />
            </span>
          </div>

          <div className="ml-auto flex shrink-0 items-center gap-2">
            <div className="flex items-center gap-1">
              <Button
                type="button"
                size="icon-sm"
                variant="outline"
                disabled={safePage <= 1}
                onClick={() => setPage((p) => Math.max(1, p - 1))}
                className="h-8 w-8"
              >
                <ChevronLeft className="h-3.5 w-3.5" />
              </Button>
              <span className="min-w-[88px] text-center text-[12px] tabular-nums text-muted-foreground">
                {safePage} / {totalPages} · {filteredRows.length}
              </span>
              <Button
                type="button"
                size="icon-sm"
                variant="outline"
                disabled={safePage >= totalPages}
                onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                className="h-8 w-8"
              >
                <ChevronRight className="h-3.5 w-3.5" />
              </Button>
            </div>
            {divider}
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={!r2Ready || publishingReg || publishingFull}
              title={r2Ready ? t("curator.publishRegistryOnly") : t("curator.r2NotReadyHint")}
              onClick={() => void handlePublishRegistry()}
              className="h-8 gap-1.5 px-3"
            >
              {publishingReg ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Fingerprint className="h-3.5 w-3.5 text-primary" />
              )}
              <span>{t("curator.publishRegistryShort")}</span>
            </Button>
            <Button
              type="button"
              size="sm"
              disabled={!r2Ready || publishingReg || publishingFull}
              title={r2Ready ? t("curator.publishFull") : t("curator.r2NotReadyHint")}
              onClick={() => void onPublishFullCatalog().then(refreshPreview)}
              className="h-8 gap-1.5 px-3"
            >
              {publishingFull ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <CloudUpload className="h-3.5 w-3.5" />
              )}
              <span>{t("curator.publishFullShort")}</span>
            </Button>
          </div>
        </div>

        {/* Unsync confirm overlay */}
        {unsyncTargets && (
          <div className="absolute inset-0 z-30 flex items-center justify-center bg-background/70 backdrop-blur-sm">
            <div className="w-[460px] max-w-[92%] rounded-xl border border-border bg-popover p-5 text-popover-foreground shadow-xl">
              <div className="flex items-start gap-3">
                <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-rose-500/12 text-rose-500">
                  <AlertTriangle className="h-[18px] w-[18px]" />
                </span>
                <div className="min-w-0 space-y-1.5">
                  <h3 className="text-[14px] font-semibold leading-5">
                    {t("curator.unsyncTitle")}
                  </h3>
                  <p className="text-[12.5px] leading-5 text-muted-foreground">
                    {t("curator.unsyncDesc", {
                      families: unsyncTargets.length,
                      fonts: unsyncTargets.reduce((n, r) => n + r.weightCount, 0),
                    })}
                  </p>
                  <div className="max-h-24 overflow-auto rounded-lg bg-muted/50 px-2.5 py-1.5 text-[11.5px] text-muted-foreground">
                    {unsyncTargets.slice(0, 12).map((r) => r.displayName).join("、")}
                    {unsyncTargets.length > 12 ? ` … +${unsyncTargets.length - 12}` : ""}
                  </div>
                </div>
              </div>

              <label className="mt-4 flex cursor-pointer items-start gap-2.5 rounded-lg border border-rose-500/30 bg-rose-500/[0.06] px-3 py-2.5 text-[12.5px] leading-5">
                <input
                  type="checkbox"
                  className="mt-[3px]"
                  checked={unsyncDeleteRemote}
                  onChange={(e) => setUnsyncDeleteRemote(e.target.checked)}
                />
                <span>{t("curator.unsyncDeleteRemote")}</span>
              </label>

              <div className="mt-4 flex justify-end gap-2">
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={unsyncing}
                  onClick={() => setUnsyncTargets(null)}
                  className="h-8 px-3.5"
                >
                  {t("curator.cancel")}
                </Button>
                <Button
                  type="button"
                  size="sm"
                  disabled={unsyncing}
                  onClick={() => void confirmUnsync()}
                  className="h-8 gap-1.5 bg-rose-600 px-3.5 text-white hover:bg-rose-600/90"
                >
                  {unsyncing ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <CloudOff className="h-3.5 w-3.5" />
                  )}
                  <span>{t("curator.unsyncConfirm")}</span>
                </Button>
              </div>
            </div>
          </div>
        )}
        {rowMenu && (() => {
          const { row, targets } = rowMenu;
          const isMulti = targets.length > 1;
          const targetFontIds = targets.flatMap((r) => r.fontIds);
          const targetTotalWeights = targets.reduce((n, r) => n + r.weightCount, 0);
          const anySynced = targets.some((r) => r.syncedCount > 0);
          const canSyncAny =
            cloudReady && targets.some((r) => !r.isMetadataOnly && r.syncedCount < r.weightCount);
          const rep = row.representative;
          const isLocalFile =
            !isMulti &&
            Boolean(rep.filePath) &&
            !rep.filePath.startsWith("cloud://") &&
            !rep.filePath.startsWith("blob:");
          const rowEvidence = evidenceMap.get(row.familyKey) || null;
          const close = () => setRowMenu(null);
          return (
            <div
              data-row-menu
              role="menu"
              style={{ position: "absolute", top: rowMenu.top, left: rowMenu.left }}
              className="z-50 w-64 max-h-[76vh] overflow-y-auto rounded-xl border border-border bg-popover p-1.5 text-[12px] text-popover-foreground shadow-popover-soft"
            >
              <div className="px-2.5 py-1.5 border-b border-border/70 mb-1">
                <div className="truncate font-semibold text-foreground">
                  {isMulti
                    ? t("curator.ctxMultiTitle", { count: targets.length })
                    : row.displayName}
                </div>
                <div className="truncate text-[11px] text-muted-foreground">
                  {isMulti
                    ? t("curator.weightsCount", { count: targetTotalWeights })
                    : `${t("curator.weightsCount", { count: row.weightCount })} · ${formatScriptsLabel(row.scripts, t)}`}
                </div>
              </div>

              {/* Quick license tier picker */}
              <div className="px-1.5 pb-1.5 pt-0.5">
                <div className="px-1 pb-1 text-[10.5px] font-medium text-muted-foreground">
                  {t("curator.ctxSetLicense")}
                </div>
                <div className="grid grid-cols-2 gap-1">
                  {TIER_FILTER_VALUES.map((tier) => {
                    const active = !isMulti && row.licenseTier === tier;
                    return (
                      <button
                        key={tier}
                        type="button"
                        disabled={busy}
                        onClick={() => {
                          close();
                          void runCurate({
                            fontIds: targetFontIds,
                            licenseTier: tier,
                            licenseSource: "manual",
                          });
                        }}
                        className={cn(
                          "rounded-md border px-2 py-1 text-left text-[11px] font-medium transition-colors hover:brightness-105 disabled:opacity-50",
                          active
                            ? TIER_SELECT_CLS[tier]
                            : "border-border/70 bg-background/60 text-foreground hover:bg-accent"
                        )}
                      >
                        {t(TIER_LABEL_KEYS[tier])}
                      </button>
                    );
                  })}
                </div>
              </div>

              <button
                type="button"
                disabled={busy}
                onClick={() => {
                  close();
                  void runCurate({
                    fontIds: targetFontIds,
                    licenseSource: "manual",
                  });
                }}
                className="flex w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-left transition-colors hover:bg-accent disabled:opacity-50"
              >
                <CheckCircle2 className="h-3.5 w-3.5 text-emerald-500 shrink-0" />
                <span>{t("curator.ctxMarkVerified")}</span>
              </button>

              <button
                type="button"
                disabled={busy}
                onClick={() => {
                  close();
                  void runCurate({
                    fontIds: targetFontIds,
                    resetLicenseToAuto: true,
                  });
                }}
                className="flex w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-left transition-colors hover:bg-accent disabled:opacity-50"
              >
                <RotateCcw className="h-3.5 w-3.5 text-muted-foreground shrink-0" />
                <span>{t("curator.bulkReset")}</span>
              </button>

              <div className="my-1 h-px bg-border/70" />

              {/* Custom style assignment */}
              <div className="px-1.5 py-1">
                <div className="px-1 pb-1 text-[10.5px] font-medium text-muted-foreground">
                  {t("curator.ctxSetStyle")}
                </div>
                <div className="flex flex-wrap gap-1">
                  {styleOptions.map((s) => {
                    const active = !isMulti && row.style === s;
                    return (
                      <button
                        key={s}
                        type="button"
                        disabled={busy}
                        onClick={() => {
                          close();
                          void runCurate({ fontIds: targetFontIds, styleOverride: s });
                        }}
                        className={cn(
                          "rounded-md border px-2 py-0.5 text-[11px] transition-colors",
                          active
                            ? "border-primary bg-primary/15 font-medium text-primary"
                            : "border-border/70 bg-background/60 text-foreground hover:bg-accent"
                        )}
                      >
                        {styleLabel(s, t)}
                      </button>
                    );
                  })}
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => {
                      close();
                      void runCurate({ fontIds: targetFontIds, clearStyleOverride: true });
                    }}
                    className="rounded-md border border-border/70 bg-background/60 px-2 py-0.5 text-[11px] text-muted-foreground hover:bg-accent hover:text-foreground"
                  >
                    {t("curator.clearStyle")}
                  </button>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => {
                      close();
                      setStyleMgr({ fontIds: targetFontIds, families: targets.length });
                    }}
                    className="rounded-md border border-dashed border-primary/50 px-2 py-0.5 text-[11px] text-primary hover:bg-primary/10"
                  >
                    {t("styleMgr.newOption")}
                  </button>
                </div>
              </div>

              <div className="my-1 h-px bg-border/70" />

              <button
                type="button"
                disabled={busy}
                onClick={() => {
                  close();
                  onAiCheckFonts(targets.map((r) => r.representative));
                }}
                className="flex w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-left transition-colors hover:bg-accent disabled:opacity-50"
              >
                <Sparkles className="h-3.5 w-3.5 text-primary shrink-0" />
                <span>{t("curator.rowAiCheck")}</span>
              </button>

              {!isMulti && onWebSearch && (
                <>
                  <button
                    type="button"
                    onClick={(e) => {
                      close();
                      onWebSearch(rep, "license", e);
                    }}
                    className="flex w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-left transition-colors hover:bg-accent"
                  >
                    <Search className="h-3.5 w-3.5 text-muted-foreground shrink-0" />
                    <span>{t("curator.rowSearchLicense")}</span>
                  </button>
                  <button
                    type="button"
                    onClick={(e) => {
                      close();
                      onWebSearch(rep, "name", e);
                    }}
                    className="flex w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-left transition-colors hover:bg-accent"
                  >
                    <Search className="h-3.5 w-3.5 text-muted-foreground shrink-0" />
                    <span>{t("curator.ctxSearchFont")}</span>
                  </button>
                </>
              )}

              {!isMulti && (
                <button
                  type="button"
                  onClick={() => {
                    close();
                    setEvidenceTarget({
                      familyKey: row.familyKey,
                      displayName: row.displayName,
                      fontIds: row.fontIds,
                      evidence: rowEvidence,
                      expiresAt: row.expiresAt,
                    });
                  }}
                  className="flex w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-left transition-colors hover:bg-accent"
                >
                  <FileCheck2 className="h-3.5 w-3.5 text-emerald-500 shrink-0" />
                  <span>{t("curator.evidenceBtn")}</span>
                </button>
              )}

              <div className="my-1 h-px bg-border/70" />

              {canSyncAny && (
                <button
                  type="button"
                  disabled={busy || syncing}
                  onClick={() => {
                    close();
                    void handleSyncRows(targets);
                  }}
                  className="flex w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-left transition-colors hover:bg-accent disabled:opacity-50"
                >
                  <CloudUpload className="h-3.5 w-3.5 text-sky-500 shrink-0" />
                  <span>{isMulti ? t("curator.bulkSync") : t("curator.rowSync")}</span>
                </button>
              )}

              {anySynced && cloudReady && (
                <button
                  type="button"
                  disabled={busy || unsyncing}
                  onClick={() => {
                    close();
                    requestUnsync(targets);
                  }}
                  className="flex w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-rose-600 transition-colors hover:bg-rose-500/10 disabled:opacity-50 dark:text-rose-400"
                >
                  <CloudOff className="h-3.5 w-3.5 shrink-0" />
                  <span>{isMulti ? t("curator.bulkUnsync") : t("curator.rowUnsync")}</span>
                </button>
              )}

              {isLocalFile && (
                <button
                  type="button"
                  onClick={() => {
                    close();
                    void revealInExplorer(rep.filePath);
                  }}
                  className="flex w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-left transition-colors hover:bg-accent"
                >
                  <FolderOpen className="h-3.5 w-3.5 text-muted-foreground shrink-0" />
                  <span>{t("ctx.openFolder")}</span>
                </button>
              )}

              {!isMulti && (
                <>
                  <button
                    type="button"
                    onClick={() => {
                      close();
                      void navigator.clipboard?.writeText(row.displayName);
                      showToast(t("curator.ctxCopied", { text: row.displayName }));
                    }}
                    className="flex w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-left transition-colors hover:bg-accent"
                  >
                    <Copy className="h-3.5 w-3.5 text-muted-foreground shrink-0" />
                    <span>{t("curator.ctxCopyName")}</span>
                  </button>
                  {rep.postscriptName && (
                    <button
                      type="button"
                      onClick={() => {
                        close();
                        void navigator.clipboard?.writeText(rep.postscriptName);
                        showToast(t("curator.ctxCopied", { text: rep.postscriptName }));
                      }}
                      className="flex w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-left transition-colors hover:bg-accent"
                    >
                      <Copy className="h-3.5 w-3.5 text-muted-foreground shrink-0" />
                      <span>{t("ctx.copyPostScript")}</span>
                    </button>
                  )}
                </>
              )}
            </div>
          );
        })()}

        {colMenu && (
          <div
            data-col-menu
            role="menu"
            style={{ position: "absolute", top: colMenu.top, left: colMenu.left }}
            className="z-50 w-52 rounded-xl border border-border bg-popover p-1.5 text-[12px] shadow-popover-soft"
          >
            <div className="px-2.5 pb-1 pt-0.5 text-[11px] font-medium text-muted-foreground">
              {t("curator.colMenuTitle")}
            </div>
            {HIDEABLE_COLS.map((key) => {
              const shown = !hiddenCols.has(key);
              return (
                <button
                  key={key}
                  type="button"
                  role="menuitemcheckbox"
                  aria-checked={shown}
                  onClick={() => toggleColHidden(key)}
                  className="flex w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-popover-foreground transition-colors hover:bg-accent"
                >
                  <span className="flex h-3.5 w-3.5 shrink-0 items-center justify-center">
                    {shown && <Check className="h-3.5 w-3.5 text-primary" />}
                  </span>
                  <span className="flex-1 truncate">{t(COL_LABEL_KEYS[key])}</span>
                </button>
              );
            })}
            <div className="my-1 h-px bg-border" />
            <button
              type="button"
              role="menuitem"
              onClick={() => {
                setColWidths({ ...DEFAULT_COL_WIDTHS });
                setHiddenCols(new Set(DEFAULT_HIDDEN_COLS));
                setColMenu(null);
              }}
              className="flex w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-popover-foreground transition-colors hover:bg-accent"
            >
              <RotateCcw className="h-3.5 w-3.5 text-muted-foreground" />
              <span>{t("curator.colShowMinimal")}</span>
            </button>
            <button
              type="button"
              role="menuitem"
              onClick={() => {
                setColWidths({ ...DEFAULT_COL_WIDTHS });
                setHiddenCols(new Set());
                setColMenu(null);
              }}
              className="flex w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-popover-foreground transition-colors hover:bg-accent"
            >
              <Columns3 className="h-3.5 w-3.5 text-muted-foreground" />
              <span>{t("curator.colShowAll")}</span>
            </button>
          </div>
        )}

        {moreMenu && selectedKeys.size > 0 && (
          <div
            data-bulk-more
            style={{ position: "absolute", top: moreMenu.top, right: moreMenu.right }}
            className="z-50 w-56 rounded-xl border border-border bg-popover p-1.5 text-[12px] shadow-popover-soft"
          >
            <button
              type="button"
              disabled={busy}
              onClick={() => {
                setMoreMenu(null);
                void runCurate({ fontIds: selectedFontIds, resetLicenseToAuto: true });
              }}
              className="flex w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-popover-foreground transition-colors hover:bg-accent disabled:opacity-50"
            >
              <RotateCcw className="h-3.5 w-3.5 text-muted-foreground" />
              <span>{t("curator.bulkReset")}</span>
            </button>
            <div className="my-1 h-px bg-border" />
            <button
              type="button"
              disabled={busy || unsyncing || !cloudReady}
              title={cloudReady ? undefined : t("curator.cloudNotReady")}
              onClick={() => {
                setMoreMenu(null);
                requestUnsync(selectedRows);
              }}
              className="flex w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-rose-600 transition-colors hover:bg-rose-500/10 disabled:opacity-50 dark:text-rose-400"
            >
              <CloudOff className="h-3.5 w-3.5" />
              <span className="flex-1">{t("curator.bulkUnsync")}</span>
              {selectedSyncedCount > 0 && (
                <span className="rounded bg-rose-500/15 px-1 font-mono text-[10.5px] tabular-nums">
                  {selectedSyncedCount}
                </span>
              )}
            </button>
          </div>
        )}

        <LicenseEvidenceDialog
          target={evidenceTarget}
          onClose={() => setEvidenceTarget(null)}
          onSave={async (ev, expiresAt, expiryChanged) => {
            const target = evidenceTarget;
            const previous: LicenseEvidence = target?.evidence || {
              familyKey: ev.familyKey,
              licenseUrl: "",
              licenseKind: "",
              proof: "",
              scopes: [],
              updatedAt: 0,
            };
            await saveLicenseEvidence(ev);
            if (target && expiryChanged) {
              await runCurate(
                expiresAt
                  ? { fontIds: target.fontIds, licenseExpiresAt: expiresAt }
                  : { fontIds: target.fontIds, clearLicenseExpiresAt: true },
                { silent: true }
              );
            }
            await refreshEvidence();
            const undoEvidence = async () => {
              try {
                await saveLicenseEvidence(previous);
                if (expiryChanged) await undoLastCuration();
                await refreshEvidence();
                await refreshHistory();
                showToast(t("curator.evidenceRestored"));
              } catch (err) {
                showToast(String(err));
              }
            };
            showToast(t("curator.evidenceSaved"), {
              label: t("curator.undoShort"),
              run: () => void undoEvidence(),
            });
          }}
        />

        <StyleCategoryManager
          open={styleMgr !== null}
          onOpenChange={(next) => !next && setStyleMgr(null)}
          fonts={fonts}
          onMigrate={async (from, to, fontIds) => {
            if (fontIds.length) await runCurate({ fontIds, styleOverride: to });
            // Folder presets that default to the old style follow the rename.
            for (const f of folders.filter((x) => x.defaultStyle === from)) {
              try {
                await setFolderOptions({ folderId: f.id, defaultStyle: to, applyToExisting: false });
              } catch (err) {
                showToast(String(err));
              }
            }
          }}
          applyHint={
            styleMgr?.fontIds
              ? t("styleMgr.applyHint", { count: styleMgr.families ?? 0 })
              : undefined
          }
          onCreated={
            styleMgr?.fontIds
              ? (value) => {
                  const ids = styleMgr.fontIds!;
                  void runCurate({ fontIds: ids, styleOverride: value });
                }
              : undefined
          }
        />
      </DialogContent>
      {typeof document !== "undefined" &&
        createPortal(
          <FontLoupeOverlay
            visible={
              open &&
              loupeEnabled &&
              !rowMenu &&
              !colMenu &&
              !moreMenu &&
              Boolean(loupeTarget)
            }
            font={loupeTarget?.font ?? null}
            pointer={loupeTarget?.pointer ?? null}
            previewText={loupeTarget?.text ?? ""}
            baseSize={20}
            zoom={loupeZoom}
          />,
          document.body
        )}
    </Dialog>
  );
};
