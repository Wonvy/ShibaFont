/// <reference types="vite/client" />
import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
  AlertCircle,
  Check,
  CheckCircle2,
  ChevronDown,
  CloudDownload,
  Copy,
  Download,
  Files,
  FileText,
  FileUp,
  FolderOpen,
  Layers,
  Loader2,
  PackageCheck,
  RefreshCw,
  SearchX,
  Sparkles,
  Trash2,
  Wand2,
  X,
} from "lucide-react";
import type {
  ActiveAppFontEntry,
  ActiveAppFontsResult,
  FontRecord,
  FontUsageRef,
  PackageFontsReport,
  ResolveFontsReport,
  TargetAppInfo,
} from "../types";
import {
  ensureFontFaceLoaded,
  getCachedFontFaceState,
  isPreviewUnloaded,
} from "../lib/fontLoader";
import { SearchOverviewTriggerButton } from "./SearchOverviewTriggerButton";
import {
  copyFontFilesToClipboard,
  extractActiveAppFonts,
  extractDocumentFontsFromFile,
  extractDocumentFontsFromPath,
  openExternalUrl,
  openSearchWindow,
  packageProjectFonts,
  pickDocumentPaths,
  queryFonts,
  resolveAndInstallFonts,
  revealInExplorer,
} from "../lib/tauri";
import { useI18n } from "../lib/i18n";
import { licenseHintKey } from "../lib/licenseHint";
import { cancelSearchOverviewHover } from "../lib/searchOverview";
import { cn } from "../lib/utils";
import {
  DIRECT_BRIDGE_APPS,
  TargetAppIcon,
  inferAppKindFromFileName,
} from "./FontToolbar";
import { Button } from "./ui/button";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "./ui/dialog";

interface HoverFontMeta {
  displayName?: string | null;
  postscriptName?: string | null;
  sourceLabel: string;
  licenseLabel: string;
  licenseNote?: string | null;
  filePath?: string | null;
  fileExt?: string | null;
  fileSize?: number | null;
}

function inferFallbackLicenseTier(fontName: string, isInstalled?: boolean): string | null {
  const s = fontName.trim();
  if (!s) return null;
  const lower = s.toLowerCase();
  if (
    /source\s*han|noto\s*(sans|serif|mono|cjk)|思源|smiley\s*sans|得意黑|lxgw|霞鹜|inter\b|roboto\b|jetbrains|fira\s*(code|sans)|lato\b|montserrat|poppins|open\s*sans|ubuntu\b|ibm\s*plex|dejavu|liberation|cascadia\s*(code|mono)|pt\s*(sans|serif|mono)|stix\s*two/i.test(
      s
    )
  ) {
    return "open_source";
  }
  if (
    /alibaba|alimama|阿里|zcool|站酷|misans|harmonyos|oppo\s*sans|vivo\s*sans|庞门正道|优设|杨任东|江城|荆南|胡晓波|字制区|汇文|苍耳|千图/i.test(
      s
    )
  ) {
    return "free_commercial";
  }
  if (
    /^(fz|hy|df|mf|rz|zh)[a-z0-9_-]|方正|汉仪|华康|造字工房|字魂|锐字|文鼎|蒙纳|monotype|gotham|din\b|proxima\s*nova|microsoft\s*yahei|微软雅黑|microsoft\s*jhenghei|微軟正黑|微软正黑|simsun|nsimsun|宋体|simhei|黑体|kaiti|楷体|fangsong|仿宋|dengxian|等线|mingliu|細明體|细明体|标楷体|標楷體|sf\s*(pro|compact|mono|arabic)|san\s*francisco|^new\s*york\b|华文|st(song|heiti|kaiti|fangsong|xihei|zhongsong|caiyun|hupo|xingkai|xinwei)|songti\s*(sc|tc)|heiti\s*(sc|tc)|kaiti\s*(sc|tc)|lantinghei/i.test(
      s
    )
  ) {
    return "restricted";
  }
  if (
    isInstalled ||
    /arial\b|times\s*new\s*roman|calibri|cambria|candara|consolas|constantia|corbel|bahnschrift|sitka|segoe\s*ui|tahoma|verdana|georgia|courier\s*new|trebuchet\s*ms|impact|comic\s*sans|palatino\s*linotype/i.test(
      lower
    )
  ) {
    return "system";
  }
  return null;
}

function formatHoverBytes(bytes?: number | null): string {
  if (!bytes || bytes <= 0) return "";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export interface ExtractedDocEntry {
  fileName: string;
  path?: string | null;
  fontNames: string[];
  fontUsages?: Record<string, FontUsageRef[]>;
  fontUsageCounts?: Record<string, number>;
}

interface FontResolveDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  initialNames?: string[];
  initialDocName?: string | null;
  initialDocPath?: string | null;
  initialDocs?: ExtractedDocEntry[];
  libraryFonts?: FontRecord[];
  apiBaseUrl?: string | null;
  targetApp: TargetAppInfo;
  targetMode: string;
  publicCatalogReady?: boolean;
  onTargetModeChange?: (mode: string) => void;
  onResolved: (report: ResolveFontsReport) => Promise<void> | void;
  onLibraryChanged?: () => Promise<void> | void;
  onSelectFont?: (font: FontRecord) => void;
  onSearchFontName?: (
    fontName: string,
    e?: { ctrlKey: boolean; metaKey: boolean }
  ) => void;
  onHoverSearchFontName?: (fontName: string, rect: DOMRect) => void;
  onNotify: (msg: string) => void;
}

type AppFontFilter = "missing" | "all" | "restricted";

const DOC_ACCEPT_LIST =
  ".pptx,.potx,.ppsx,.docx,.dotx,.svg,.html,.htm,.css,.psd,.psb,.idml,.indd,.ai,.pdf,.eps,.sketch,.xd,.cdr";

function getParentDir(filePath?: string | null): string | null {
  if (!filePath) return null;
  const trimmed = filePath.trim().replace(/[\\/]+$/, "");
  const lastSlash = Math.max(trimmed.lastIndexOf("/"), trimmed.lastIndexOf("\\"));
  if (lastSlash <= 0) return null;
  return trimmed.slice(0, lastSlash);
}

function getDirBaseName(dirPath?: string | null): string | null {
  if (!dirPath) return null;
  const trimmed = dirPath.trim().replace(/[\\/]+$/, "");
  if (!trimmed || /^[A-Za-z]:$/.test(trimmed)) return null;
  const lastSlash = Math.max(trimmed.lastIndexOf("/"), trimmed.lastIndexOf("\\"));
  const seg = lastSlash >= 0 ? trimmed.slice(lastSlash + 1) : trimmed;
  const clean = seg.trim().replace(/[\\/:*?"<>|]/g, "_");
  return clean || null;
}

function getDefaultPackageFolderName(projectDir?: string | null): string {
  const base = getDirBaseName(projectDir);
  return base ? `${base}_Fonts` : "Fonts";
}

function joinDir(dir: string, folderName: string): string {
  const cleanDir = dir.replace(/[\\/]+$/, "");
  const sep = cleanDir.includes("\\") ? "\\" : "/";
  const cleanFolder = folderName.trim().replace(/[\\/:*?"<>|]/g, "_") || "Fonts";
  return `${cleanDir}${sep}${cleanFolder}`;
}

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 KB";
  if (bytes >= 1024 * 1024) {
    return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
  }
  return `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

function statusSortRank(status: string): number {
  switch (status) {
    case "missing_matched_cloud":
      return 0;
    case "missing_matched_local":
      return 1;
    case "installed":
      return 3;
    default:
      return 2;
  }
}

function dedupeNames(names: string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of names) {
    const trimmed = raw.trim();
    if (!trimmed) continue;
    const key = trimmed.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(trimmed);
  }
  return out;
}

type DisplayUsageItem = FontUsageRef & { docName?: string };

const ASIDE_DEFAULT_WIDTH = 224;
const ASIDE_MIN_WIDTH = 165;
const ASIDE_MAX_WIDTH = 340;
const ASIDE_WIDTH_STORAGE_KEY = "shibafont_resolve_aside_width";

function readStoredAsideWidth(): number {
  if (typeof window === "undefined") return ASIDE_DEFAULT_WIDTH;
  const raw = Number(window.localStorage.getItem(ASIDE_WIDTH_STORAGE_KEY));
  if (!Number.isFinite(raw) || raw <= 0) return ASIDE_DEFAULT_WIDTH;
  return Math.max(ASIDE_MIN_WIDTH, Math.min(ASIDE_MAX_WIDTH, Math.round(raw)));
}

function compactFontKey(name: string): string {
  return name.toLowerCase().replace(/[^a-z0-9\u4e00-\u9fff]/g, "");
}

const SYMBOL_FONT_EXACT = new Set([
  "symbol",
  "symbolmt",
  "standardsymbols",
  "standardsymbolsps",
  "webdings",
  "marlett",
  "mtextra",
]);

const SYMBOL_FONT_PREFIXES = [
  "wingdings",
  "webdings",
  "zapfdingbats",
  "dingbats",
  "bookshelfsymbol",
  "segoemdl2",
  "segoefluenticons",
  "holomdl2",
  "materialicons",
  "fontawesome",
  "icomoon",
  "iconfont",
];

function isSymbolFontName(rawName: string): boolean {
  const ck = compactFontKey(rawName.trim());
  if (!ck) return false;
  if (SYMBOL_FONT_EXACT.has(ck)) return true;
  return SYMBOL_FONT_PREFIXES.some((prefix) => ck.startsWith(prefix));
}

function isLocalLibraryFont(f: FontRecord): boolean {
  return (
    f.sourceType !== "cloud" &&
    f.sourceType !== "public" &&
    !f.filePath.startsWith("cloud://")
  );
}

function libraryMatchRank(f: FontRecord): number {
  if (f.isInstalled || f.isActivated) return 3;
  if (isLocalLibraryFont(f)) return 2;
  return 1;
}

const SYSTEM_FAMILY_ALIASES: Record<string, string[]> = {
  microsoftyahei: ["Microsoft YaHei"],
  microsoftyaheiui: ["Microsoft YaHei UI", "Microsoft YaHei"],
  simhei: ["SimHei"],
  simsun: ["SimSun"],
  kaiti: ["KaiTi"],
  fangsong: ["FangSong"],
  pingfangsc: ["PingFang SC"],
  pingfangtc: ["PingFang TC"],
  segoeui: ["Segoe UI"],
  consolas: ["Consolas"],
  georgia: ["Georgia"],
  arial: ["Arial"],
  timesnewroman: ["Times New Roman"],
  couriernew: ["Courier New"],
  inter: ["Inter"],
};

const systemFamilyProbeCache = new Map<string, string | null>();
let probeCtx: CanvasRenderingContext2D | null | undefined;

function getProbeCtx(): CanvasRenderingContext2D | null {
  if (probeCtx !== undefined) return probeCtx;
  if (typeof document === "undefined") {
    probeCtx = null;
    return null;
  }
  const canvas = document.createElement("canvas");
  probeCtx = canvas.getContext("2d");
  return probeCtx;
}

function isCanvasFontAvailable(familyName: string): boolean {
  const ctx = getProbeCtx();
  if (!ctx) return false;
  const sample = "mmmmmmmmmmlli123456字体测试";
  const escaped = familyName.replace(/"/g, '\\"');
  for (const base of ["monospace", "sans-serif", "serif"]) {
    ctx.font = `48px ${base}`;
    const baseWidth = ctx.measureText(sample).width;
    ctx.font = `48px "${escaped}", ${base}`;
    const testWidth = ctx.measureText(sample).width;
    if (Math.abs(testWidth - baseWidth) > 0.1) {
      return true;
    }
  }
  return false;
}

function detectInstalledSystemFamily(rawName: string): string | null {
  const trimmed = rawName.trim();
  if (!trimmed) return null;
  const cacheKey = trimmed.toLowerCase();
  if (systemFamilyProbeCache.has(cacheKey)) {
    return systemFamilyProbeCache.get(cacheKey) ?? null;
  }

  const candidates: string[] = [trimmed];
  const dashIdx = trimmed.indexOf("-");
  if (dashIdx > 1) {
    candidates.push(trimmed.slice(0, dashIdx));
  }
  const compact = compactFontKey(trimmed);
  for (const [aliasKey, families] of Object.entries(SYSTEM_FAMILY_ALIASES)) {
    if (compact === aliasKey || compact.startsWith(aliasKey)) {
      candidates.push(...families);
    }
  }

  const seen = new Set<string>();
  let resolved: string | null = null;
  for (const cand of candidates) {
    const clean = cand.trim();
    if (!clean || seen.has(clean.toLowerCase())) continue;
    seen.add(clean.toLowerCase());
    if (isCanvasFontAvailable(clean)) {
      resolved = `"${clean.replace(/"/g, '\\"')}", sans-serif`;
      break;
    }
  }
  systemFamilyProbeCache.set(cacheKey, resolved);
  return resolved;
}

function mergeDocFontNames(entries: ExtractedDocEntry[]): string[] {
  return dedupeNames(entries.flatMap((entry) => entry.fontNames));
}

const DEV_MOCK_DOCS: ExtractedDocEntry[] = [
  {
    fileName: "主视觉海报_定稿.psd",
    path: "D:\\Design\\Brand2026\\主视觉海报_定稿.psd",
    fontNames: [
      "SourceHanSansCN-Bold",
      "Microsoft YaHei",
      "AlibabaPuHuiTi-2-65-Medium",
      "SmileySans-Oblique",
      "Georgia",
    ],
    fontUsages: {
      "sourcehansanscn-bold": [
        { location: "图层「主标题_Autumn」", snippet: "2026 秋季新品主视觉发布会" },
        { location: "图层「副标题说明」", snippet: "全系搭载新一代自研渲染引擎" },
      ],
      "microsoft yahei": [
        { location: "图层「活动时间」", snippet: "2026.10.18 - 10.25 限时开启" },
      ],
      "alibabapuhuiti-2-65-medium": [
        { location: "图层「卖点卡片_01」", snippet: "轻量设计，极速匹配缺失字体" },
        { location: "图层「隐藏角标」", snippet: "（纯空格）", hidden: true },
      ],
      "smileysans-oblique": [
        { location: "图层「限时折扣」", snippet: "LIMITED EDITION 限量首发" },
      ],
      georgia: [
        { location: "图层「Editorial Quote」", snippet: "Typography with soul & clarity" },
      ],
    },
    fontUsageCounts: {
      "sourcehansanscn-bold": 11,
    },
  },
  {
    fileName: "品牌画册_内页.ai",
    path: "D:\\Design\\Brand2026\\品牌画册_内页.ai",
    fontNames: [
      "SourceHanSansCN-Bold",
      "FZXiaoBiaoSong-B05S",
      "NotoSerifSC-SemiBold",
      "Consolas",
      "Wingdings",
    ],
    fontUsages: {
      "sourcehansanscn-bold": [
        { location: "画板 03「目录页」", snippet: "01 品牌缘起 / Brand Story" },
      ],
      "fzxiaobiaosong-b05s": [
        { location: "画板 01「封面大字」", snippet: "山海之间 · 设计白皮书" },
      ],
      consolas: [
        { location: "画板 08「参数表」", snippet: "HEX #4F46E5 · RGB(79,70,229)" },
      ],
    },
    fontUsageCounts: {
      "sourcehansanscn-bold": 3,
    },
  },
  {
    fileName: "新品发布会.pptx",
    path: "D:\\Design\\Brand2026\\新品发布会.pptx",
    fontNames: [
      "HarmonyOS_Sans_SC_Regular",
      "PingFangSC-Semibold",
      "Georgia",
      "JetBrainsMono-Regular",
    ],
    fontUsages: {
      harmonyos_sans_sc_regular: [
        { location: "第 3 页", snippet: "核心功能演示与实时同步架构" },
        { location: "第 7 页", snippet: "支持跨平台字体自动补全" },
      ],
      "pingfangsc-semibold": [
        { location: "第 1 页", snippet: "ShibaFont Studio 2.0" },
      ],
      "jetbrainsmono-regular": [
        { location: "第 11 页", snippet: "npx shibafont --sync --verify" },
      ],
    },
  },
  {
    fileName: "活动落地页.sketch",
    path: "D:\\Design\\Brand2026\\活动落地页.sketch",
    fontNames: [
      "AlibabaPuHuiTi-2-65-Medium",
      "ZCOOLKuaiLe-Regular",
      "Microsoft YaHei",
    ],
    fontUsages: {
      "zcoolkuaile-regular": [
        { location: "Sketch 画板", snippet: "立即预约早鸟名额" },
      ],
      "microsoft yahei": [
        { location: "Sketch 画板", snippet: "常见问题与版权授权说明" },
      ],
    },
  },
];

const DEV_MOCK_ACTIVE_APP: ActiveAppFontsResult = {
  appKind: "photoshop",
  appLabel: "Photoshop",
  documentName: "秋季新品主视觉_v3.psd",
  documentPath: "D:\\Projects\\AutumnCampaign\\秋季新品主视觉_v3.psd",
  projectDir: "D:\\Projects\\AutumnCampaign",
  allFontNames: [
    "SourceHanSansCN-Bold",
    "AlibabaPuHuiTi-2-65-Medium",
    "SmileySans-Oblique",
    "FZXiaoBiaoSong-B05S",
    "NotoSerifSC-SemiBold",
    "ZCOOLKuaiLe-Regular",
    "DINPro-Medium",
    "Microsoft YaHei",
    "Georgia",
    "Consolas",
  ],
  missingFontNames: [
    "SourceHanSansCN-Bold",
    "AlibabaPuHuiTi-2-65-Medium",
    "SmileySans-Oblique",
    "FZXiaoBiaoSong-B05S",
    "NotoSerifSC-SemiBold",
    "ZCOOLKuaiLe-Regular",
    "DINPro-Medium",
  ],
  fonts: [
    {
      name: "SourceHanSansCN-Bold",
      status: "missing_matched_cloud",
      matchedDisplayName: "思源黑体 CN Bold",
      isInstalled: false,
      isActivated: false,
      licenseTier: "open_source",
      licenseNote: "SIL OFL 1.1 免费商用",
      usages: [
        { location: "图层「主标题_Autumn」", snippet: "2026 秋季新品主视觉" },
        { location: "图层「行动按钮」", snippet: "立即探索更多灵感" },
      ],
      usageCount: 14,
    },
    {
      name: "AlibabaPuHuiTi-2-65-Medium",
      status: "missing_matched_cloud",
      matchedDisplayName: "阿里巴巴普惠体 2.0 65 Medium",
      isInstalled: false,
      isActivated: false,
      licenseTier: "free_commercial",
      licenseNote: "官方永久免费商用",
      usages: [
        { location: "图层「特性描述_01」", snippet: "智能匹配项目缺失字体并一键打包" },
        { location: "图层「辅助占位符」", snippet: "（纯空格）", hidden: true },
      ],
    },
    {
      name: "SmileySans-Oblique",
      status: "missing_matched_local",
      matchedDisplayName: "得意黑 Smiley Sans",
      isInstalled: false,
      isActivated: false,
      licenseTier: "open_source",
      licenseNote: "OFL 开源免费商用",
      usages: [
        { location: "图层「角标贴纸」", snippet: "NEW ARRIVAL 限量" },
      ],
    },
    {
      name: "FZXiaoBiaoSong-B05S",
      status: "missing_matched_cloud",
      matchedDisplayName: "方正小标宋简体",
      isInstalled: false,
      isActivated: false,
      licenseTier: "restricted",
      licenseNote: "方正商业授权字体，商用需单独购买授权",
      usages: [
        { location: "图层「竖排副标」", snippet: "东方美学与现代字体的对话" },
      ],
    },
    {
      name: "NotoSerifSC-SemiBold",
      status: "missing_matched_local",
      matchedDisplayName: "思源宋体 Noto Serif SC",
      isInstalled: false,
      isActivated: false,
      licenseTier: "open_source",
    },
    {
      name: "ZCOOLKuaiLe-Regular",
      status: "missing_matched_cloud",
      matchedDisplayName: "站酷快乐体",
      isInstalled: false,
      isActivated: false,
      licenseTier: "free_commercial",
    },
    {
      name: "DINPro-Medium",
      status: "missing",
      isInstalled: false,
      isActivated: false,
      licenseTier: "commercial_check",
    },
    {
      name: "Microsoft YaHei",
      status: "installed",
      matchedDisplayName: "微软雅黑",
      isInstalled: true,
      isActivated: true,
      licenseTier: "purchased",
      usages: [
        { location: "图层「底部版权声明」", snippet: "© 2026 ShibaFont Studio" },
      ],
    },
    {
      name: "Georgia",
      status: "installed",
      matchedDisplayName: "Georgia",
      isInstalled: true,
      isActivated: true,
      licenseTier: "purchased",
      usages: [
        { location: "图层「英文引言」", snippet: "Design is intelligence made visible." },
      ],
    },
    {
      name: "Consolas",
      status: "installed",
      matchedDisplayName: "Consolas",
      isInstalled: true,
      isActivated: true,
      licenseTier: "purchased",
      usages: [
        { location: "图层「版本编号」", snippet: "BUILD 2026.12 · REV-03" },
      ],
    },
  ],
};

export const FontResolveDialog: React.FC<FontResolveDialogProps> = ({
  open,
  onOpenChange,
  initialNames,
  initialDocName,
  initialDocPath,
  initialDocs,
  libraryFonts = [],
  apiBaseUrl = null,
  targetApp,
  targetMode,
  publicCatalogReady = false,
  onResolved,
  onLibraryChanged,
  onSelectFont,
  onSearchFontName,
  onHoverSearchFontName,
  onNotify,
}) => {
  const { t, locale } = useI18n();
  const [fontNames, setFontNames] = useState<string[]>([]);
  const [docEntries, setDocEntries] = useState<ExtractedDocEntry[]>([]);
  const [selectedDocIndex, setSelectedDocIndex] = useState<number | "all">("all");
  const [hoveredSources, setHoveredSources] = useState<string[]>([]);
  const [hoveredUsage, setHoveredUsage] = useState<{
    fontName: string;
    usages: DisplayUsageItem[];
    totalCount: number;
    rect: DOMRect;
    anchorRect?: DOMRect | null;
    meta?: HoverFontMeta;
  } | null>(null);
  const hoverTimerRef = useRef<number | null>(null);
  const HOVER_POPOVER_DELAY_MS = 450;

  const clearHoveredUsage = useCallback(() => {
    if (hoverTimerRef.current != null) {
      window.clearTimeout(hoverTimerRef.current);
      hoverTimerRef.current = null;
    }
    setHoveredUsage(null);
  }, []);

  const scheduleHoveredUsage = useCallback(
    (payload: {
      fontName: string;
      usages: DisplayUsageItem[];
      totalCount: number;
      rect: DOMRect;
      anchorRect?: DOMRect | null;
      meta?: HoverFontMeta;
    }) => {
      if (hoverTimerRef.current != null) {
        window.clearTimeout(hoverTimerRef.current);
        hoverTimerRef.current = null;
      }
      setHoveredUsage(null);
      hoverTimerRef.current = window.setTimeout(() => {
        hoverTimerRef.current = null;
        setHoveredUsage(payload);
      }, HOVER_POPOVER_DELAY_MS);
    },
    []
  );

  useEffect(() => {
    return () => {
      if (hoverTimerRef.current != null) {
        window.clearTimeout(hoverTimerRef.current);
        hoverTimerRef.current = null;
      }
    };
  }, []);
  const [fullLibraryFonts, setFullLibraryFonts] = useState<FontRecord[]>([]);
  const [selectedNames, setSelectedNames] = useState<Set<string>>(new Set());
  const lastSelectedIdxRef = useRef<number | null>(null);
  const [copyingFiles, setCopyingFiles] = useState(false);

  useEffect(() => {
    if (!open) {
      setSelectedNames(new Set());
      lastSelectedIdxRef.current = null;
      return;
    }
    let cancelled = false;
    queryFonts({})
      .then((all) => {
        if (!cancelled && all.length > 0) setFullLibraryFonts(all);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [open, libraryFonts]);

  const effectiveLibraryFonts = useMemo(
    () => (fullLibraryFonts.length > 0 ? fullLibraryFonts : libraryFonts),
    [fullLibraryFonts, libraryFonts]
  );
  const [asideWidth, setAsideWidth] = useState<number>(() =>
    readStoredAsideWidth()
  );
  const asideWidthRef = useRef<number>(asideWidth);
  asideWidthRef.current = asideWidth;
  const [resizingAside, setResizingAside] = useState(false);
  const asideDragRef = useRef<{ startX: number; startWidth: number } | null>(null);
  const [loadedFamilies, setLoadedFamilies] = useState<Record<string, string>>({});
  const [docFilterMode, setDocFilterMode] = useState<AppFontFilter>("all");
  const [resolvingSingleName, setResolvingSingleName] = useState<string | null>(null);
  const [extractingDoc, setExtractingDoc] = useState(false);
  const [docDragging, setDocDragging] = useState(false);
  const docInputRef = useRef<HTMLInputElement>(null);
  const dialogContentRef = useRef<HTMLDivElement>(null);

  const [readingActive, setReadingActive] = useState(false);
  const [activeError, setActiveError] = useState<string | null>(null);
  const [activeAppResult, setActiveAppResult] = useState<ActiveAppFontsResult | null>(
    null
  );
  const [activeFilterMode, setActiveFilterMode] = useState<AppFontFilter>("missing");

  const [packOptsOpen, setPackOptsOpen] = useState(false);
  const packOptsRef = useRef<HTMLDivElement>(null);
  const [installOptsOpen, setInstallOptsOpen] = useState(false);
  const installOptsRef = useRef<HTMLDivElement>(null);

  const [installMode, setInstallMode] = useState<"install" | "activate">("activate");
  const [running, setRunning] = useState(false);
  const [report, setReport] = useState<ResolveFontsReport | null>(null);

  const [customPackageFolderName, setCustomPackageFolderName] = useState<string | null>(null);
  const [skipRestricted, setSkipRestricted] = useState(false);
  const [packaging, setPackaging] = useState(false);
  const [packageReport, setPackageReport] = useState<PackageFontsReport | null>(null);

  const effectiveAppKind =
    targetMode === "auto" ? targetApp.appKind : targetMode;
  const canReadDirect = DIRECT_BRIDGE_APPS.has(effectiveAppKind);
  const detectedBridgeAppName =
    targetApp.appKind !== "unknown" && DIRECT_BRIDGE_APPS.has(effectiveAppKind)
      ? targetApp.displayLabel
      : targetMode !== "auto" && DIRECT_BRIDGE_APPS.has(targetMode)
        ? targetMode
        : null;

  const docExtractedNames = useMemo(
    () => mergeDocFontNames(docEntries),
    [docEntries]
  );

  const libraryMatchMap = useMemo(() => {
    const exact = new Map<string, FontRecord>();
    const compact = new Map<string, FontRecord>();
    const putBest = (
      map: Map<string, FontRecord>,
      key: string,
      candidate: FontRecord
    ) => {
      if (!key) return;
      const existing = map.get(key);
      if (!existing || libraryMatchRank(candidate) > libraryMatchRank(existing)) {
        map.set(key, candidate);
      }
    };
    for (const f of effectiveLibraryFonts) {
      const keys = [
        f.postscriptName,
        f.displayName,
        f.familyEn,
        f.familyZh,
        f.fullName,
        ...(f.nameAliases || []),
      ];
      for (const rawKey of keys) {
        if (!rawKey) continue;
        const lower = rawKey.trim().toLowerCase();
        putBest(exact, lower, f);
        putBest(compact, compactFontKey(rawKey), f);
      }
    }
    return { exact, compact };
  }, [effectiveLibraryFonts]);

  const findLibraryMatch = useCallback(
    (rawName: string): FontRecord | null => {
      const clean = rawName.trim();
      if (!clean) return null;
      const lower = clean.toLowerCase();
      return (
        libraryMatchMap.exact.get(lower) ||
        libraryMatchMap.compact.get(compactFontKey(clean)) ||
        null
      );
    },
    [libraryMatchMap]
  );

  const resolveLiveDocStatus = useCallback(
    (
      rawName: string
    ): {
      status:
        | "installed"
        | "missing_matched_local"
        | "missing_matched_cloud"
        | "pending";
      matchedFont: FontRecord | null;
    } => {
      const lib = findLibraryMatch(rawName);
      if (lib && (lib.isInstalled || lib.isActivated)) {
        return { status: "installed", matchedFont: lib };
      }
      if (detectInstalledSystemFamily(rawName)) {
        return { status: "installed", matchedFont: lib };
      }
      if (lib) {
        return {
          status: isLocalLibraryFont(lib)
            ? "missing_matched_local"
            : "missing_matched_cloud",
          matchedFont: lib,
        };
      }
      return { status: "pending", matchedFont: null };
    },
    [findLibraryMatch]
  );

  const reportItemByName = useMemo(() => {
    const map = new Map<string, ResolveFontsReport["items"][number]>();
    if (!report) return map;
    for (const item of report.items) {
      map.set(item.requestedName.trim().toLowerCase(), item);
    }
    return map;
  }, [report]);

  const docStatsByIndex = useMemo(() => {
    return docEntries.map((entry) => {
      const names = dedupeNames(entry.fontNames);
      let missing = 0;
      for (const n of names) {
        if (resolveLiveDocStatus(n).status !== "installed") {
          missing += 1;
        }
      }
      return { total: names.length, missing };
    });
  }, [docEntries, resolveLiveDocStatus]);

  const docFontRows = useMemo(() => {
    const map = new Map<
      string,
      {
        name: string;
        sources: string[];
        usages: DisplayUsageItem[];
        usageCount: number;
        seenUsageKeys: Set<string>;
      }
    >();
    for (const entry of docEntries) {
      const seenFontInEntry = new Set<string>();
      for (const raw of entry.fontNames) {
        const clean = raw.trim();
        if (!clean) continue;
        const key = clean.toLowerCase();
        if (seenFontInEntry.has(key)) continue;
        seenFontInEntry.add(key);

        let existing = map.get(key);
        if (!existing) {
          existing = {
            name: clean,
            sources: [],
            usages: [],
            usageCount: 0,
            seenUsageKeys: new Set<string>(),
          };
          map.set(key, existing);
        }
        if (!existing.sources.includes(entry.fileName)) {
          existing.sources.push(entry.fileName);
        }
        const entryUsages = entry.fontUsages?.[key] || [];
        const entryCount = Math.max(
          entry.fontUsageCounts?.[key] ?? 0,
          entryUsages.length
        );
        existing.usageCount += entryCount;
        for (const u of entryUsages) {
          if (existing.usages.length >= 8) break;
          const dedupeKey = `${entry.fileName}|${u.location}|${u.snippet}|${u.hidden ? 1 : 0}`;
          if (existing.seenUsageKeys.has(dedupeKey)) continue;
          existing.seenUsageKeys.add(dedupeKey);
          existing.usages.push({ ...u, docName: entry.fileName });
        }
      }
    }
    return Array.from(map.values()).map(
      ({ name, sources, usages, usageCount }) => ({
        name,
        sources,
        usages,
        usageCount: Math.max(usageCount, usages.length),
      })
    );
  }, [docEntries]);

  const allDocScopeRows = useMemo(() => {
    if (docEntries.length === 0) return [];
    const baseRows =
      selectedDocIndex === "all" || selectedDocIndex >= docEntries.length
        ? docFontRows
        : (() => {
            const target = docEntries[selectedDocIndex];
            if (!target) return docFontRows;
            return dedupeNames(target.fontNames).map((name) => {
              const key = name.toLowerCase();
              const rawUsages = (target.fontUsages?.[key] || []).map((u) => ({
                ...u,
              }));
              const count = Math.max(
                target.fontUsageCounts?.[key] ?? 0,
                rawUsages.length
              );
              return {
                name,
                sources: [target.fileName],
                usages: rawUsages,
                usageCount: count,
              };
            });
          })();
    return baseRows
      .map((row) => {
        const live = resolveLiveDocStatus(row.name);
        const matchedItem = reportItemByName.get(row.name.toLowerCase()) || null;
        const displayFont = matchedItem?.font || live.matchedFont;
        return {
          ...row,
          live,
          matchedItem,
          displayFont,
        };
      })
      .sort(
        (a, b) =>
          (a.live.status === "installed" ? 1 : 0) -
          (b.live.status === "installed" ? 1 : 0)
      );
  }, [
    docEntries,
    docFontRows,
    selectedDocIndex,
    resolveLiveDocStatus,
    reportItemByName,
  ]);

  const docMissingCount = useMemo(
    () =>
      allDocScopeRows.filter((r) => r.live.status !== "installed").length,
    [allDocScopeRows]
  );

  const docRiskSummary = useMemo(() => {
    let safe = 0;
    let check = 0;
    let restricted = 0;
    for (const r of allDocScopeRows) {
      const tier = r.displayFont?.licenseTier;
      if (!tier) continue;
      if (
        tier === "open_source" ||
        tier === "free_commercial" ||
        tier === "purchased"
      ) {
        safe += 1;
      } else if (tier === "restricted") {
        restricted += 1;
      } else {
        check += 1;
      }
    }
    return {
      total: safe + check + restricted,
      safe,
      check,
      restricted,
    };
  }, [allDocScopeRows]);

  const visibleDocRows = useMemo(() => {
    if (docFilterMode === "missing") {
      return allDocScopeRows.filter((r) => r.live.status !== "installed");
    }
    if (docFilterMode === "restricted") {
      return allDocScopeRows.filter(
        (r) => r.displayFont?.licenseTier === "restricted"
      );
    }
    return allDocScopeRows;
  }, [allDocScopeRows, docFilterMode]);

  useEffect(() => {
    if (!open) return;
    const candidates = new Map<string, FontRecord>();
    for (const row of allDocScopeRows) {
      const reportFont = row.matchedItem?.font;
      if (reportFont && (reportFont.isInstalled || reportFont.isActivated)) {
        candidates.set(reportFont.id, reportFont);
      } else {
        const libFont = row.live.matchedFont;
        if (libFont && (libFont.isInstalled || libFont.isActivated)) {
          candidates.set(libFont.id, libFont);
        }
      }
    }
    if (activeAppResult) {
      for (const f of activeAppResult.fonts) {
        if (!f.isInstalled && !f.isActivated && f.status !== "installed") continue;
        const libFont =
          (f.matchedFontId &&
            libraryFonts.find((lf) => lf.id === f.matchedFontId)) ||
          findLibraryMatch(f.name);
        if (libFont && (libFont.isInstalled || libFont.isActivated)) {
          candidates.set(libFont.id, libFont);
        }
      }
    }
    const missing = Array.from(candidates.values()).filter(
      (f) => !loadedFamilies[f.id]
    );
    if (missing.length === 0) return;

    let cancelled = false;
    void Promise.all(
      missing.slice(0, 24).map(async (f) => {
        try {
          const cssFamily = await ensureFontFaceLoaded(f, apiBaseUrl);
          return [f.id, cssFamily] as const;
        } catch {
          return null;
        }
      })
    ).then((results) => {
      if (cancelled) return;
      const updates: Record<string, string> = {};
      for (const item of results) {
        if (item && item[1]) {
          updates[item[0]] = item[1];
        }
      }
      if (Object.keys(updates).length > 0) {
        setLoadedFamilies((prev) => ({ ...prev, ...updates }));
      }
    });
    return () => {
      cancelled = true;
    };
  }, [
    open,
    allDocScopeRows,
    activeAppResult,
    libraryFonts,
    findLibraryMatch,
    loadedFamilies,
    apiBaseUrl,
  ]);

  const resolveRealFontFamily = useCallback(
    (
      rawName: string,
      opts?: { allowSystemProbe?: boolean; matchedFont?: FontRecord | null }
    ): string | null => {
      if (isSymbolFontName(rawName)) {
        return null;
      }
      const matched = opts?.matchedFont;
      if (matched && (matched.isInstalled || matched.isActivated)) {
        return (
          loadedFamilies[matched.id] ||
          `"${(matched.familyZh || matched.familyEn || matched.displayName).replace(/"/g, '\\"')}", sans-serif`
        );
      }
      const lib = findLibraryMatch(rawName);
      if (lib && (lib.isInstalled || lib.isActivated)) {
        return (
          loadedFamilies[lib.id] ||
          `"${(lib.familyZh || lib.familyEn || lib.displayName).replace(/"/g, '\\"')}", sans-serif`
        );
      }
      if (opts?.allowSystemProbe === false) {
        return null;
      }
      return detectInstalledSystemFamily(rawName);
    },
    [findLibraryMatch, loadedFamilies]
  );

  const isRowPreviewPending = useCallback(
    (font: FontRecord | null | undefined): boolean => {
      if (!font || (!font.isInstalled && !font.isActivated)) return false;
      if (loadedFamilies[font.id]) return false;
      return isPreviewUnloaded(font, getCachedFontFaceState(font, "full").status);
    },
    [loadedFamilies]
  );

  useEffect(() => {
    if (!resizingAside) return;
    const prevCursor = document.body.style.cursor;
    const prevUserSelect = document.body.style.userSelect;
    document.body.style.cursor = "col-resize";
    document.body.style.userSelect = "none";
    const onMove = (e: MouseEvent) => {
      const drag = asideDragRef.current;
      if (!drag) return;
      const next = Math.max(
        ASIDE_MIN_WIDTH,
        Math.min(ASIDE_MAX_WIDTH, Math.round(drag.startWidth + (e.clientX - drag.startX)))
      );
      setAsideWidth(next);
    };
    const onUp = () => {
      asideDragRef.current = null;
      setResizingAside(false);
      if (typeof window !== "undefined") {
        window.localStorage.setItem(
          ASIDE_WIDTH_STORAGE_KEY,
          String(asideWidthRef.current)
        );
      }
    };
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
    return () => {
      document.body.style.cursor = prevCursor;
      document.body.style.userSelect = prevUserSelect;
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
    };
  }, [resizingAside]);

  const docBanner = useMemo(() => {
    if (docEntries.length === 0) return null;
    const count = docExtractedNames.length;
    if (docEntries.length === 1) {
      return count > 0
        ? t("resolve.docExtracted", { name: docEntries[0].fileName, count })
        : t("resolve.docEmpty", { name: docEntries[0].fileName });
    }
    return count > 0
      ? t("resolve.docMultiExtracted", { files: docEntries.length, count })
      : t("resolve.docMultiEmpty", { files: docEntries.length });
  }, [docEntries, docExtractedNames.length, t]);

  useEffect(() => {
    if (!packOptsOpen && !installOptsOpen) return;
    const onPointerDown = (e: MouseEvent) => {
      const target = e.target as Node;
      if (
        packOptsOpen &&
        packOptsRef.current &&
        !packOptsRef.current.contains(target)
      ) {
        setPackOptsOpen(false);
      }
      if (
        installOptsOpen &&
        installOptsRef.current &&
        !installOptsRef.current.contains(target)
      ) {
        setInstallOptsOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setPackOptsOpen(false);
        setInstallOptsOpen(false);
      }
    };
    window.addEventListener("mousedown", onPointerDown);
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("mousedown", onPointerDown);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [packOptsOpen, installOptsOpen]);

  const deriveNamesForFilter = useCallback(
    (res: ActiveAppFontsResult, mode: AppFontFilter): string[] => {
      if (mode === "missing") return dedupeNames(res.missingFontNames);
      if (mode === "restricted") {
        return dedupeNames(
          res.fonts.filter((f) => f.licenseTier === "restricted").map((f) => f.name)
        );
      }
      return dedupeNames(res.allFontNames);
    },
    []
  );

  const applyActiveAppResult = useCallback(
    (res: ActiveAppFontsResult, preferredFilter?: AppFontFilter) => {
      setActiveAppResult(res);
      setActiveError(null);
      setDocEntries([]);
      const nextMode: AppFontFilter =
        preferredFilter ?? (res.missingFontNames.length > 0 ? "missing" : "all");
      setActiveFilterMode(nextMode);
      setFontNames(deriveNamesForFilter(res, nextMode));
    },
    [deriveNamesForFilter]
  );

  const handleReadActiveApp = useCallback(
    async (silent = false, modeOverride?: string) => {
      const modeToUse = modeOverride ?? targetMode;
      setReadingActive(true);
      if (!silent) {
        setActiveError(null);
      }
      try {
        const res = await extractActiveAppFonts(modeToUse);
        applyActiveAppResult(res);
        if (!silent) {
          onNotify(
            t("resolve.activeSummary", {
              app: res.appLabel,
              doc: res.documentName,
              total: res.allFontNames.length,
              missing: res.missingFontNames.length,
            })
          );
        }
      } catch (err) {
        const msg = String(err instanceof Error ? err.message : err);
        if (!silent) {
          setActiveError(msg);
          onNotify(msg);
        }
      } finally {
        setReadingActive(false);
      }
    },
    [applyActiveAppResult, onNotify, t, targetMode]
  );

  const wasOpenRef = useRef(false);
  useEffect(() => {
    const justOpened = open && !wasOpenRef.current;
    wasOpenRef.current = open;
    if (!open) {
      setPackOptsOpen(false);
      setInstallOptsOpen(false);
      setHoveredSources([]);
      clearHoveredUsage();
      return;
    }

    if (initialDocs && initialDocs.length > 0) {
      const cleanEntries = initialDocs.map((d) => ({
        fileName: d.fileName,
        path: d.path ?? null,
        fontNames: dedupeNames(d.fontNames),
        fontUsages: d.fontUsages,
        fontUsageCounts: d.fontUsageCounts,
      }));
      setActiveAppResult(null);
      setActiveError(null);
      setPackageReport(null);
      setReport(null);
      setSelectedDocIndex("all");
      setDocFilterMode("all");
      clearHoveredUsage();
      setDocEntries(cleanEntries);
      setFontNames(mergeDocFontNames(cleanEntries));
      return;
    }

    if (initialDocName || (initialNames && initialNames.length > 0)) {
      const cleanNames = dedupeNames(initialNames || []);
      const singleEntries: ExtractedDocEntry[] = initialDocName
        ? [
            {
              fileName: initialDocName,
              path: initialDocPath ?? null,
              fontNames: cleanNames,
            },
          ]
        : [];
      setActiveAppResult(null);
      setActiveError(null);
      setPackageReport(null);
      setReport(null);
      setSelectedDocIndex("all");
      setDocEntries(singleEntries);
      setFontNames(cleanNames);
      return;
    }

    if (justOpened) {
      setFontNames([]);
      setActiveAppResult(null);
      setActiveError(null);
      setReport(null);
      setPackageReport(null);
      setSelectedDocIndex("all");
      setDocEntries([]);
      if (canReadDirect) {
        void handleReadActiveApp(true);
      }
    }
  }, [
    open,
    initialDocs,
    initialNames,
    initialDocName,
    initialDocPath,
    canReadDirect,
    handleReadActiveApp,
  ]);

  const handleSwitchFilterMode = (mode: AppFontFilter) => {
    setActiveFilterMode(mode);
    if (!activeAppResult) return;
    setFontNames(deriveNamesForFilter(activeAppResult, mode));
  };

  const applyExtractedDocEntries = (
    extracted: ExtractedDocEntry[],
    append = false
  ) => {
    if (extracted.length === 0) return;

    const baseEntries = append ? [...docEntries] : [];
    for (const next of extracted) {
      const existingIdx = baseEntries.findIndex(
        (e) =>
          (next.path && e.path && e.path.toLowerCase() === next.path.toLowerCase()) ||
          e.fileName.toLowerCase() === next.fileName.toLowerCase()
      );
      if (existingIdx >= 0) {
        baseEntries[existingIdx] = next;
      } else {
        baseEntries.push(next);
      }
    }

    const merged = mergeDocFontNames(baseEntries);
    setActiveAppResult(null);
    setActiveError(null);
    setPackageReport(null);
    setReport(null);
    if (!append) {
      setSelectedDocIndex("all");
      setDocFilterMode("all");
    }
    setDocEntries(baseEntries);
    setFontNames(merged);

    if (baseEntries.length === 1) {
      onNotify(
        merged.length > 0
          ? t("resolve.docExtracted", {
              name: baseEntries[0].fileName,
              count: merged.length,
            })
          : t("resolve.docEmpty", { name: baseEntries[0].fileName })
      );
    } else {
      onNotify(
        merged.length > 0
          ? t("resolve.docMultiExtracted", {
              files: baseEntries.length,
              count: merged.length,
            })
          : t("resolve.docMultiEmpty", { files: baseEntries.length })
      );
    }
  };

  const handleExtractFiles = async (files: File[], append = false) => {
    if (files.length === 0) return;
    setExtractingDoc(true);
    try {
      const extracted: ExtractedDocEntry[] = [];
      for (const file of files) {
        try {
          const res = await extractDocumentFontsFromFile(file);
          extracted.push({
            fileName: res.fileName,
            path: null,
            fontNames: dedupeNames(res.fontNames),
            fontUsages: res.fontUsages,
            fontUsageCounts: res.fontUsageCounts,
          });
        } catch (err) {
          onNotify(String(err));
        }
      }
      applyExtractedDocEntries(extracted, append);
    } finally {
      setExtractingDoc(false);
    }
  };

  const handlePickDocuments = async (append = false) => {
    const picked = await pickDocumentPaths();
    if (picked === null) {
      docInputRef.current?.click();
      return;
    }
    if (picked.length === 0) return;
    setExtractingDoc(true);
    try {
      const extracted: ExtractedDocEntry[] = [];
      for (const docPath of picked) {
        try {
          const res = await extractDocumentFontsFromPath(docPath);
          extracted.push({
            fileName: res.fileName,
            path: docPath,
            fontNames: dedupeNames(res.fontNames),
            fontUsages: res.fontUsages,
            fontUsageCounts: res.fontUsageCounts,
          });
        } catch (err) {
          onNotify(String(err));
        }
      }
      applyExtractedDocEntries(extracted, append);
    } finally {
      setExtractingDoc(false);
    }
  };

  const handleRemoveDocEntry = (idxToRemove: number) => {
    const next = docEntries.filter((_, idx) => idx !== idxToRemove);
    setDocEntries(next);
    setFontNames(mergeDocFontNames(next));
    setSelectedDocIndex((prev) => {
      if (prev === "all") return "all";
      if (prev === idxToRemove) return "all";
      if (prev > idxToRemove) return prev - 1;
      return prev;
    });
  };

  const handleClearDocs = () => {
    setDocEntries([]);
    setSelectedDocIndex("all");
    setHoveredSources([]);
    clearHoveredUsage();
    setFontNames([]);
    setReport(null);
    setPackageReport(null);
  };

  const handleLoadDevMockDocs = () => {
    setActiveAppResult(null);
    setActiveError(null);
    setPackageReport(null);
    setReport(null);
    setSelectedDocIndex("all");
    setDocFilterMode("all");
    setHoveredSources([]);
    clearHoveredUsage();
    setDocEntries(DEV_MOCK_DOCS);
    setFontNames(mergeDocFontNames(DEV_MOCK_DOCS));
  };

  const handleLoadDevMockApp = () => {
    setPackageReport(null);
    setReport(null);
    clearHoveredUsage();
    applyActiveAppResult(DEV_MOCK_ACTIVE_APP, "all");
  };

  const handleRun = async () => {
    if (activeResolveNames.length === 0) {
      onNotify(t("resolve.emptyInput"));
      return;
    }
    setRunning(true);
    try {
      const res = await resolveAndInstallFonts(activeResolveNames, {
        autoDownload: true,
        installMode,
        syncCloudFirst: false,
      });
      setReport(res);
      await onResolved(res);
      if (activeAppResult && canReadDirect) {
        try {
          const refreshed = await extractActiveAppFonts(targetMode);
          const preserveFilter: AppFontFilter =
            activeFilterMode === "all" ? "all" : "missing";
          applyActiveAppResult(refreshed, preserveFilter);
        } catch {
          // ignore refresh errors after resolve
        }
      }
      onNotify(
        t("resolve.doneSummary", {
          matched: res.matched,
          total: res.total,
          installed: res.installedOrActivated,
        })
      );
    } catch (err) {
      onNotify(String(err));
    } finally {
      setRunning(false);
    }
  };

  const handleResolveSingleFont = async (fontName: string) => {
    if (resolvingSingleName) return;
    setResolvingSingleName(fontName);
    try {
      const res = await resolveAndInstallFonts([fontName], {
        autoDownload: true,
        installMode,
        syncCloudFirst: false,
      });
      setReport((prev) => {
        if (!prev) return res;
        const map = new Map(
          prev.items.map((it) => [it.requestedName.trim().toLowerCase(), it])
        );
        for (const nextItem of res.items) {
          map.set(nextItem.requestedName.trim().toLowerCase(), nextItem);
        }
        const items = Array.from(map.values());
        return {
          total: items.length,
          matched: items.filter((i) => i.status !== "not_found").length,
          downloaded: prev.downloaded + res.downloaded,
          installedOrActivated: prev.installedOrActivated + res.installedOrActivated,
          notFound: items.filter((i) => i.status === "not_found").length,
          items,
        };
      });
      await onResolved(res);
      if (activeAppResult && canReadDirect) {
        try {
          const refreshed = await extractActiveAppFonts(targetMode);
          applyActiveAppResult(refreshed, activeFilterMode);
        } catch {
          // ignore refresh errors
        }
      }
      if (res.items[0]) {
        onNotify(`${fontName}: ${res.items[0].message}`);
      }
    } catch (err) {
      onNotify(String(err));
    } finally {
      setResolvingSingleName(null);
    }
  };

  const handleCopyFontName = async (fontName: string) => {
    try {
      await navigator.clipboard.writeText(fontName);
      onNotify(t("resolve.copiedFontName", { name: fontName }));
    } catch (err) {
      onNotify(String(err));
    }
  };

  const handleSearchFont = (
    fontName: string,
    e?: { ctrlKey: boolean; metaKey: boolean }
  ) => {
    const clean = fontName.trim();
    if (!clean) return;
    if (onSearchFontName) {
      onSearchFontName(clean, e);
      return;
    }
    const query = locale.startsWith("en") ? `"${clean}" font` : `${clean} 字体`;
    const url = `https://www.bing.com/search?q=${encodeURIComponent(query)}`;
    const open =
      e && (e.ctrlKey || e.metaKey)
        ? openExternalUrl(url)
        : openSearchWindow(url, t("search.windowTitle", { query }), {
            mobile: t("search.modeMobile"),
            desktop: t("search.modeDesktop"),
            openInBrowser: t("search.openInBrowser"),
            close: t("search.close"),
          });
    void open.catch((err) => onNotify(String(err)));
  };

  const activeDocEntry =
    selectedDocIndex !== "all" ? docEntries[selectedDocIndex] : docEntries[0];
  const effectiveProjectDir =
    activeAppResult?.projectDir ||
    getParentDir(
      activeDocEntry?.path || docEntries.find((d) => d.path)?.path || initialDocPath
    ) ||
    null;
  const effectiveDocName =
    activeAppResult?.documentName ||
    activeDocEntry?.fileName ||
    initialDocName ||
    null;
  const defaultPackageFolderName = getDefaultPackageFolderName(effectiveProjectDir);
  const packageFolderName =
    customPackageFolderName !== null
      ? customPackageFolderName
      : defaultPackageFolderName;

  useEffect(() => {
    setCustomPackageFolderName(null);
  }, [effectiveProjectDir]);

  const riskSummary = useMemo(() => {
    const entries = activeAppResult?.fonts || [];
    let safe = 0;
    let check = 0;
    let restricted = 0;
    for (const f of entries) {
      if (
        f.licenseTier === "open_source" ||
        f.licenseTier === "free_commercial" ||
        f.licenseTier === "purchased" ||
        f.licenseTier === "system"
      ) {
        safe += 1;
      } else if (f.licenseTier === "restricted") {
        restricted += 1;
      } else {
        check += 1;
      }
    }
    return { total: entries.length, safe, check, restricted };
  }, [activeAppResult]);

  const displayedAppFonts = useMemo(() => {
    const entries = activeAppResult?.fonts || [];
    const seen = new Set<string>();
    const deduped: ActiveAppFontEntry[] = [];
    for (const f of entries) {
      const k = f.name.trim().toLowerCase();
      if (!k || seen.has(k)) continue;
      seen.add(k);
      deduped.push(f);
    }
    const filtered = deduped.filter((f) => {
      if (activeFilterMode === "missing") return f.status !== "installed";
      if (activeFilterMode === "restricted") return f.licenseTier === "restricted";
      return true;
    });
    return [...filtered].sort(
      (a, b) => statusSortRank(a.status) - statusSortRank(b.status)
    );
  }, [activeAppResult, activeFilterMode]);

  const activeResolveNames = useMemo(() => {
    if (!activeAppResult && docEntries.length > 0) {
      return allDocScopeRows
        .filter((r) => r.live.status !== "installed")
        .map((r) => r.name);
    }
    return fontNames;
  }, [activeAppResult, docEntries.length, allDocScopeRows, fontNames]);

  const resolveCount = activeResolveNames.length;

  const packageFontNames = useMemo(() => {
    if (activeAppResult && activeAppResult.allFontNames.length > 0) {
      return dedupeNames(activeAppResult.allFontNames);
    }
    if (!activeAppResult && docEntries.length > 0) {
      return allDocScopeRows.map((r) => r.name);
    }
    return activeResolveNames;
  }, [activeAppResult, docEntries.length, allDocScopeRows, activeResolveNames]);

  const handlePackageFonts = async () => {
    if (packageFontNames.length === 0) {
      onNotify(t("package.emptyFonts"));
      return;
    }
    setPackaging(true);
    try {
      const res = await packageProjectFonts({
        names: packageFontNames,
        projectDir: effectiveProjectDir,
        folderName:
          customPackageFolderName?.trim() ||
          (effectiveProjectDir ? defaultPackageFolderName : undefined),
        documentName: effectiveDocName || undefined,
        appLabel: activeAppResult?.appLabel || detectedBridgeAppName || undefined,
        autoDownload: true,
        syncCloudFirst: false,
        skipRestricted,
      });
      if (!res) return;
      setPackageReport(res);
      if (res.downloadedCount > 0 && onLibraryChanged) {
        await onLibraryChanged();
      }
      onNotify(
        t("package.doneSummary", {
          count: res.packagedCount,
          size: formatBytes(res.totalBytes),
          dir: res.targetDir,
        })
      );
    } catch (err) {
      onNotify(String(err instanceof Error ? err.message : err));
    } finally {
      setPackaging(false);
    }
  };

  const statusBadge = (status: string) => {
    switch (status) {
      case "downloaded_and_installed":
      case "installed":
      case "already_installed":
        return "border-emerald-600/35 bg-emerald-500/12 text-emerald-700 dark:border-emerald-500/40 dark:bg-emerald-500/15 dark:text-emerald-400";
      case "downloaded_and_activated":
      case "activated":
        return "border-sky-600/35 bg-sky-500/12 text-sky-700 dark:border-sky-500/40 dark:bg-sky-500/15 dark:text-sky-400";
      case "matched_cloud":
        return "border-amber-600/40 bg-amber-500/14 text-amber-800 dark:border-amber-500/40 dark:bg-amber-500/15 dark:text-amber-300";
      default:
        return "border-border bg-muted text-muted-foreground";
    }
  };

  const statusLabel = (status: string) => {
    switch (status) {
      case "downloaded_and_installed":
        return t("resolve.statusDownloadedInstalled");
      case "downloaded_and_activated":
        return t("resolve.statusDownloadedActivated");
      case "installed":
        return t("resolve.statusInstalled");
      case "already_installed":
        return t("resolve.statusAlreadyInstalled");
      case "activated":
        return t("resolve.statusActivated");
      case "matched_cloud":
        return t("resolve.statusMatchedCloud");
      default:
        return t("resolve.statusNotFound");
    }
  };

  const dotClass = (entry: ActiveAppFontEntry) => {
    switch (entry.status) {
      case "installed":
        return "bg-emerald-500";
      case "missing_matched_local":
        return "bg-sky-500";
      case "missing_matched_cloud":
        return "bg-amber-500";
      default:
        return "bg-muted-foreground/45";
    }
  };

  const statusTextClass = (entry: ActiveAppFontEntry) => {
    switch (entry.status) {
      case "installed":
        return "text-emerald-700 dark:text-emerald-400";
      case "missing_matched_local":
        return "text-sky-700 dark:text-sky-400";
      case "missing_matched_cloud":
        return "text-amber-700 dark:text-amber-400";
      default:
        return "text-muted-foreground";
    }
  };

  const chipStatusHint = (entry: ActiveAppFontEntry) => {
    switch (entry.status) {
      case "installed":
        return t("resolve.chipInstalled");
      case "missing_matched_local":
        return t("resolve.chipLocalMatch");
      case "missing_matched_cloud":
        return t("resolve.chipCloudMatch");
      default:
        return t("resolve.chipMissing");
    }
  };

  const liveDocStatusMeta = (
    status: "installed" | "missing_matched_local" | "missing_matched_cloud" | "pending"
  ) => {
    switch (status) {
      case "installed":
        return {
          dotCls: "bg-emerald-500",
          textCls: "text-emerald-600 dark:text-emerald-400",
          label: t("resolve.chipInstalled"),
        };
      case "missing_matched_local":
        return {
          dotCls: "bg-sky-500",
          textCls: "text-sky-600 dark:text-sky-400",
          label: t("resolve.chipLocalMatch"),
        };
      case "missing_matched_cloud":
        return {
          dotCls: "bg-amber-600 dark:bg-amber-500",
          textCls: "text-amber-700 dark:text-amber-400",
          label: t("resolve.chipCloudMatch"),
        };
      default:
        return {
          dotCls: "bg-muted-foreground/45",
          textCls: "text-muted-foreground",
          label: t("resolve.statusPending"),
        };
    }
  };

  const licensePillInfo = (tier?: string | null) => ({
    ...licensePillStyle(tier),
    hint: t(licenseHintKey(tier)),
  });
  const licensePillStyle = (tier?: string | null) => {
    switch (tier) {
      case "open_source":
        return {
          label: t("license.openSource"),
          cls: "bg-emerald-500/15 text-emerald-600 dark:text-emerald-400",
        };
      case "free_commercial":
        return {
          label: t("license.freeCommercial"),
          cls: "bg-emerald-500/15 text-emerald-600 dark:text-emerald-400",
        };
      case "purchased":
        return {
          label: t("license.purchased"),
          cls: "bg-sky-500/15 text-sky-600 dark:text-sky-400",
        };
      case "system":
        return {
          label: t("license.system"),
          cls: "bg-teal-500/15 text-teal-600 dark:text-teal-400",
        };
      case "restricted":
        return {
          label: t("license.restricted"),
          cls: "bg-muted/70 text-muted-foreground",
        };
      default:
        return {
          label: t("license.commercialCheck"),
          cls: "bg-muted/70 text-muted-foreground",
        };
    }
  };

  const resolveRowLicense = (
    tier?: string | null,
    fontName?: string,
    isInstalled?: boolean
  ) => {
    const effective =
      tier && tier.trim()
        ? tier.trim()
        : fontName
          ? inferFallbackLicenseTier(fontName, isInstalled)
          : null;
    if (!effective) {
      return {
        unknown: true as const,
        label: t("resolve.licenseUnknown"),
        cls: "text-muted-foreground/45",
        hint: t("resolve.licenseUnknownHint"),
      };
    }
    return {
      unknown: false as const,
      ...licensePillInfo(effective),
    };
  };

  const describeFontSource = (font?: FontRecord | null, isInstalled?: boolean): string => {
    if (font) {
      if (font.sourceType === "system" || font.isInstalled) {
        return t("resolve.hoverSourceSystem");
      }
      if (font.sourceType === "cloud" || font.sourceType === "public" || font.filePath.startsWith("cloud://")) {
        return t("resolve.hoverSourceCloud");
      }
      return t("resolve.hoverSourceFolder");
    }
    if (isInstalled) return t("resolve.hoverSourceSystem");
    return t("resolve.hoverSourceUnmatched");
  };

  const buildHoverMeta = (
    fontName: string,
    font: FontRecord | null | undefined,
    lic: { label: string },
    extraNote?: string | null,
    isInstalled?: boolean
  ): HoverFontMeta => ({
    displayName: font?.displayName || null,
    postscriptName: font?.postscriptName || null,
    sourceLabel: describeFontSource(font, isInstalled),
    licenseLabel: lic.label,
    licenseNote: font?.licenseNote || extraNote || null,
    filePath: font?.filePath || null,
    fileExt: font?.fileExt || null,
    fileSize: font?.fileSize || null,
  });

  const isLocalPath = (p?: string | null) =>
    Boolean(p) && !p!.startsWith("cloud://") && !p!.startsWith("public://") && !p!.startsWith("blob:");

  const toggleRowSelected = (
    name: string,
    idx: number,
    orderedNames: string[],
    shiftKey: boolean
  ) => {
    setSelectedNames((prev) => {
      const next = new Set(prev);
      if (shiftKey && lastSelectedIdxRef.current !== null) {
        const start = Math.min(lastSelectedIdxRef.current, idx);
        const end = Math.max(lastSelectedIdxRef.current, idx);
        for (let i = start; i <= end; i++) {
          if (orderedNames[i]) next.add(orderedNames[i]);
        }
      } else if (next.has(name)) {
        next.delete(name);
      } else {
        next.add(name);
      }
      return next;
    });
    lastSelectedIdxRef.current = idx;
  };

  const toggleSelectAllRows = (orderedNames: string[]) => {
    setSelectedNames((prev) => {
      const allSelected = orderedNames.length > 0 && orderedNames.every((n) => prev.has(n));
      if (allSelected) return new Set();
      return new Set(orderedNames);
    });
  };

  const collectSelectedLocalPaths = useCallback((): string[] => {
    const paths: string[] = [];
    const seen = new Set<string>();
    const addFont = (f?: FontRecord | null) => {
      if (!f || !isLocalPath(f.filePath)) return;
      if (seen.has(f.filePath)) return;
      seen.add(f.filePath);
      paths.push(f.filePath);
    };
    if (activeAppResult) {
      for (const f of activeAppResult.fonts) {
        if (!selectedNames.has(f.name)) continue;
        const lib = f.matchedFontId
          ? effectiveLibraryFonts.find((lf) => lf.id === f.matchedFontId) || findLibraryMatch(f.name)
          : findLibraryMatch(f.name);
        addFont(lib);
      }
    } else {
      for (const row of allDocScopeRows) {
        if (!selectedNames.has(row.name)) continue;
        addFont(row.displayFont || findLibraryMatch(row.name));
      }
    }
    return paths;
  }, [activeAppResult, allDocScopeRows, effectiveLibraryFonts, findLibraryMatch, selectedNames]);

  const handleCopySelectedFiles = useCallback(async () => {
    const paths = collectSelectedLocalPaths();
    if (paths.length === 0) {
      onNotify(t("resolve.noLocalFilesSelected"));
      return;
    }
    setCopyingFiles(true);
    try {
      const count = await copyFontFilesToClipboard(paths);
      onNotify(
        count > 1
          ? t("notice.copiedFontFilesMulti", { count })
          : t("notice.copiedFontFile")
      );
    } catch (err) {
      onNotify(String(err));
    } finally {
      setCopyingFiles(false);
    }
  }, [collectSelectedLocalPaths, onNotify, t]);

  // Escape closes inner popovers first, then closes the Smart Font Match dialog.
  useEffect(() => {
    if (!open) return;
    const onEsc = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.preventDefault();
      e.stopPropagation();
      if (packOptsOpen || installOptsOpen) {
        setPackOptsOpen(false);
        setInstallOptsOpen(false);
        return;
      }
      onOpenChange(false);
    };
    window.addEventListener("keydown", onEsc, true);
    return () => window.removeEventListener("keydown", onEsc, true);
  }, [open, packOptsOpen, installOptsOpen, onOpenChange]);

  // Ctrl/Cmd+C inside the Smart Font Match dialog copies selected font files to OS clipboard
  useEffect(() => {
    if (!open || selectedNames.size === 0) return;
    const onKey = (e: KeyboardEvent) => {
      if (!(e.ctrlKey || e.metaKey) || e.shiftKey || e.altKey) return;
      if (e.key.toLowerCase() !== "c") return;
      const active = document.activeElement as HTMLElement | null;
      const tag = active?.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;
      if (window.getSelection()?.toString().trim()) return;
      e.preventDefault();
      void handleCopySelectedFiles();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, selectedNames.size, handleCopySelectedFiles]);

  const selectedLocalCount = useMemo(
    () => (selectedNames.size > 0 ? collectSelectedLocalPaths().length : 0),
    [selectedNames.size, collectSelectedLocalPaths]
  );

  const renderSelectionBar = () =>
    selectedNames.size > 0 ? (
      <div className="shrink-0 flex items-center justify-between gap-2 border-b border-primary/25 bg-primary/[0.06] px-5 py-1.5 text-[12px]">
        <span className="font-medium text-primary tabular-nums">
          {t("resolve.selectedCount", { count: selectedNames.size })}
        </span>
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            disabled={copyingFiles || selectedLocalCount === 0}
            onClick={() => void handleCopySelectedFiles()}
            title={selectedLocalCount === 0 ? t("resolve.noLocalFilesSelected") : undefined}
            className="inline-flex h-7 items-center gap-1.5 rounded-md bg-primary px-2.5 text-[12px] font-medium text-primary-foreground transition-colors hover:bg-primary/90 disabled:opacity-45"
          >
            <Files className="h-3.5 w-3.5" />
            <span>{t("resolve.copySelectedFiles", { count: selectedLocalCount })}</span>
          </button>
          <button
            type="button"
            onClick={() => setSelectedNames(new Set())}
            className="inline-flex h-7 items-center rounded-md px-2 text-[12px] text-muted-foreground hover:bg-accent hover:text-foreground"
          >
            {t("resolve.clearSelected")}
          </button>
        </div>
      </div>
    ) : null;

  const destPreviewPath = effectiveProjectDir
    ? joinDir(effectiveProjectDir, packageFolderName.trim() || defaultPackageFolderName)
    : null;

  const isEmptyState = !activeAppResult && docEntries.length === 0;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        ref={dialogContentRef}
        onDragOver={(e) => {
          e.preventDefault();
          setDocDragging(true);
        }}
        onDragLeave={() => setDocDragging(false)}
        onDrop={(e) => {
          e.preventDefault();
          setDocDragging(false);
          const files = Array.from(e.dataTransfer.files || []);
          if (files.length > 0) {
            void handleExtractFiles(files, docEntries.length > 0 && !activeAppResult);
          }
        }}
        className="max-w-[820px] h-[min(720px,88vh)] p-0 flex flex-col overflow-hidden"
      >
        {/* Unified Top Bar (Row 1) */}
        <DialogHeader className="shrink-0 border-b border-border/60 px-5 py-3 pr-11">
          <div className="flex items-center justify-between gap-3">
            <div className="flex items-center gap-2.5 min-w-0 flex-1">
              <DialogTitle className="flex items-center gap-2 text-[14.5px] font-semibold shrink-0">
                <Wand2 className="h-4 w-4 text-primary shrink-0" />
                <span>{t("resolve.title")}</span>
              </DialogTitle>
              {activeAppResult ? (
                <>
                  <span className="h-3.5 w-px bg-border/80 shrink-0" />
                  <div
                    title={`${activeAppResult.appLabel} · ${activeAppResult.documentName}${
                      activeAppResult.projectDir
                        ? ` (${activeAppResult.projectDir})`
                        : ""
                    }`}
                    className="flex items-center gap-1.5 min-w-0 text-xs text-muted-foreground"
                  >
                    <TargetAppIcon
                      kind={activeAppResult.appKind}
                      className="h-4 w-4 shrink-0"
                    />
                    <span className="truncate font-medium text-foreground/90">
                      {activeAppResult.documentName}
                    </span>
                  </div>
                </>
              ) : docEntries.length > 0 ? (
                <>
                  <span className="h-3.5 w-px bg-border/80 shrink-0" />
                  {docEntries.length === 1 ? (
                    <div className="flex items-center gap-1.5 min-w-0 text-xs text-muted-foreground">
                      <TargetAppIcon
                        kind={inferAppKindFromFileName(docEntries[0].fileName)}
                        className="h-4 w-4 shrink-0"
                      />
                      <span className="truncate font-medium text-foreground/90">
                        {docEntries[0].fileName}
                      </span>
                    </div>
                  ) : (
                    <span className="truncate text-xs text-muted-foreground tabular-nums">
                      {t("resolve.docCountShort", { count: docEntries.length })}
                    </span>
                  )}
                </>
              ) : null}
            </div>

            <div className="flex items-center gap-1.5 shrink-0">
              {import.meta.env.DEV && (
                <div className="flex items-center gap-0.5 rounded-md border border-border/60 bg-surface/60 p-0.5 text-[12px]">
                  <button
                    type="button"
                    onClick={handleLoadDevMockDocs}
                    className="rounded px-1.5 py-0.5 text-muted-foreground hover:bg-background hover:text-foreground transition-colors"
                  >
                    多文档
                  </button>
                  <button
                    type="button"
                    onClick={handleLoadDevMockApp}
                    className="rounded px-1.5 py-0.5 text-muted-foreground hover:bg-background hover:text-foreground transition-colors"
                  >
                    PS
                  </button>
                </div>
              )}

              {activeAppResult ? (
                <>
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    disabled={readingActive}
                    onClick={() => void handleReadActiveApp(false)}
                    className="h-7 gap-1 px-2 text-[12px] rounded-md text-muted-foreground hover:text-foreground"
                  >
                    <RefreshCw
                      className={cn("h-3 w-3", readingActive && "animate-spin")}
                    />
                    <span>{t("resolve.readActiveShort")}</span>
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant="secondary"
                    disabled={extractingDoc}
                    onClick={() => void handlePickDocuments(false)}
                    className="h-7 gap-1 px-2.5 text-[12px] rounded-md"
                  >
                    <FileUp className="h-3 w-3" />
                    <span>{t("resolve.pickDocBtn")}</span>
                  </Button>
                </>
              ) : docEntries.length > 0 ? (
                <>
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    disabled={readingActive}
                    onClick={() => void handleReadActiveApp(false)}
                    className="h-7 gap-1 px-2 text-[12px] rounded-md text-muted-foreground hover:text-foreground"
                  >
                    <RefreshCw
                      className={cn("h-3 w-3", readingActive && "animate-spin")}
                    />
                    <span>{t("resolve.readActiveShort")}</span>
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant="secondary"
                    disabled={extractingDoc}
                    onClick={() =>
                      void handlePickDocuments(docEntries.length > 0 && !activeAppResult)
                    }
                    className="h-7 gap-1 px-2.5 text-[12px] rounded-md"
                  >
                    {extractingDoc ? (
                      <Loader2 className="h-3 w-3 animate-spin" />
                    ) : (
                      <FileUp className="h-3 w-3" />
                    )}
                    <span>{t("resolve.addDocs")}</span>
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    title={t("resolve.clearDocs")}
                    onClick={handleClearDocs}
                    className="h-7 w-7 p-0 text-muted-foreground hover:text-destructive rounded-md"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </Button>
                </>
              ) : (
                publicCatalogReady && (
                  <span className="inline-flex items-center gap-1.5 text-[12px] text-muted-foreground shrink-0">
                    <span className="h-1.5 w-1.5 rounded-full bg-emerald-500" />
                    <span>{t("resolve.publicSourceBadge")}</span>
                  </span>
                )
              )}
            </div>
          </div>
        </DialogHeader>

        {/* Edge-to-Edge Unboxed Content Body */}
        <div className="flex-1 min-h-0 flex flex-col text-xs overflow-hidden">
          <input
            ref={docInputRef}
            type="file"
            multiple
            accept={DOC_ACCEPT_LIST}
            className="hidden"
            onChange={(e) => {
              const files = Array.from(e.target.files || []);
              if (files.length > 0) {
                void handleExtractFiles(files, docEntries.length > 0 && !activeAppResult);
              }
              e.currentTarget.value = "";
            }}
          />

          {/* Case A: Unified Empty Hero Canvas */}
          {isEmptyState && (
            <div className="flex-1 min-h-0 flex p-5">
              <div
                className={cn(
                  "flex-1 flex flex-col items-center justify-center gap-4 rounded-2xl border border-dashed px-6 text-center transition-colors",
                  docDragging
                    ? "border-primary bg-primary/10"
                    : "border-border/80 bg-surface/35"
                )}
              >
              <div className="h-12 w-12 rounded-2xl bg-primary/15 text-primary flex items-center justify-center">
                {extractingDoc || readingActive ? (
                  <Loader2 className="h-5 w-5 animate-spin" />
                ) : (
                  <FileUp className="h-5 w-5" />
                )}
              </div>

              <div className="space-y-1.5">
                <div className="text-[13.5px] font-medium text-foreground">
                  {t("resolve.unifiedDropTitle")}
                </div>
                <div className="text-[12px] text-muted-foreground max-w-md leading-relaxed">
                  {t("resolve.dropDocHint")}
                </div>
              </div>

              {/* Side-by-Side Primary Source Buttons */}
              <div className="flex flex-wrap items-center justify-center gap-2.5 pt-1">
                <Button
                  type="button"
                  size="sm"
                  disabled={readingActive || extractingDoc}
                  onClick={() => void handleReadActiveApp(false)}
                  className="h-9 gap-2 rounded-xl px-4 text-xs"
                >
                  {readingActive ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : detectedBridgeAppName ? (
                    <TargetAppIcon kind={effectiveAppKind} />
                  ) : (
                    <RefreshCw className="h-3.5 w-3.5" />
                  )}
                  <span>
                    {readingActive
                      ? t("resolve.readingActive")
                      : detectedBridgeAppName
                        ? t("resolve.readAppNamed", { app: detectedBridgeAppName })
                        : t("resolve.readActiveBtn")}
                  </span>
                </Button>

                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={extractingDoc || readingActive}
                  onClick={() => void handlePickDocuments(false)}
                  className="h-9 gap-2 rounded-xl px-4 text-xs bg-background/80"
                >
                  {extractingDoc ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <FileUp className="h-3.5 w-3.5" />
                  )}
                  <span>{t("resolve.pickDocBtn")}</span>
                </Button>
              </div>

              {activeError && (
                <div className="mt-1 flex max-w-md items-start gap-2 rounded-xl bg-amber-500/10 px-3.5 py-2 text-left text-[12px] text-amber-700 dark:text-amber-400">
                  <AlertCircle className="h-3.5 w-3.5 shrink-0 mt-0.5" />
                  <span className="leading-snug">{activeError}</span>
                </div>
              )}

              {import.meta.env.DEV && (
                <div className="mt-2 flex flex-wrap items-center justify-center gap-2 border-t border-dashed border-border/60 pt-3 text-[12px] text-muted-foreground">
                  <span>DEV 调试：</span>
                  <button
                    type="button"
                    onClick={handleLoadDevMockDocs}
                    className="rounded-lg bg-surface px-2.5 py-1 text-foreground/85 hover:bg-primary/10 hover:text-primary transition-colors"
                  >
                    模拟多设计文档 (4)
                  </button>
                  <button
                    type="button"
                    onClick={handleLoadDevMockApp}
                    className="rounded-lg bg-surface px-2.5 py-1 text-foreground/85 hover:bg-primary/10 hover:text-primary transition-colors"
                  >
                    模拟 PS 项目 (10)
                  </button>
                </div>
              )}
              </div>
            </div>
          )}

          {/* Case B: Active Open App Result (Flat, Unboxed) */}
          {activeAppResult && (
            <div
              className={cn(
                "flex-1 min-h-0 flex flex-col transition-colors",
                docDragging && "bg-primary/5"
              )}
            >
              {/* Beautified Single-Column Tabular Font List (Flat Edge-to-Edge) */}
              {displayedAppFonts.length > 0 ? (
                <div className="flex-1 min-h-0 flex flex-col overflow-hidden">
                  {renderSelectionBar()}
                  <div className="h-9 shrink-0 grid grid-cols-[36px_minmax(0,1fr)_126px_112px] items-center gap-3 border-b border-border/50 bg-surface/55 px-6 text-[12px] font-medium text-muted-foreground select-none">
                    <span className="flex items-center justify-center">
                      <input
                        type="checkbox"
                        checked={
                          displayedAppFonts.length > 0 &&
                          displayedAppFonts.every((f) => selectedNames.has(f.name))
                        }
                        onChange={() =>
                          toggleSelectAllRows(displayedAppFonts.map((f) => f.name))
                        }
                        className="h-3.5 w-3.5 accent-[hsl(var(--primary))]"
                      />
                    </span>
                    <span>{t("resolve.colFont")}</span>
                    <span className="pl-7">{t("resolve.colLicense")}</span>
                    <span className="text-right">{t("resolve.colStatus")}</span>
                  </div>
                  <div
                    onScroll={clearHoveredUsage}
                    onMouseLeave={clearHoveredUsage}
                    className="flex-1 min-h-0 overflow-y-auto divide-y divide-border/40"
                  >
                    {displayedAppFonts.map((f, idx) => {
                      const matchedLib = f.matchedFontId
                        ? effectiveLibraryFonts.find((lf) => lf.id === f.matchedFontId) || findLibraryMatch(f.name)
                        : findLibraryMatch(f.name);
                      const lic = resolveRowLicense(
                        f.licenseTier || matchedLib?.licenseTier,
                        f.name,
                        f.isInstalled || f.status === "installed"
                      );
                      const usages = f.usages || [];
                      const totalUsageCount = Math.max(
                        f.usageCount || 0,
                        usages.length
                      );
                      const allowRealFont =
                        f.isInstalled || f.isActivated || f.status === "installed";
                      const realFontFamily = allowRealFont
                        ? resolveRealFontFamily(f.name, {
                            allowSystemProbe: true,
                            matchedFont: matchedLib,
                          })
                        : null;
                      const isBusy = resolvingSingleName === f.name;
                      const isChecked = selectedNames.has(f.name);
                      const canResolveRow =
                        f.status === "missing_matched_local" ||
                        f.status === "missing_matched_cloud";
                      const canCopyRow = f.status === "missing";
                      return (
                        <div
                          key={`${f.name}-${idx}`}
                          onClick={(e) => {
                            if (e.ctrlKey || e.metaKey || e.shiftKey) {
                              toggleRowSelected(
                                f.name,
                                idx,
                                displayedAppFonts.map((x) => x.name),
                                e.shiftKey
                              );
                              return;
                            }
                            if (canCopyRow) {
                              handleSearchFont(f.name, e);
                            }
                          }}
                          onMouseEnter={(e) => {
                            const rowRect = e.currentTarget.getBoundingClientRect();
                            const previewEl =
                              e.currentTarget.querySelector<HTMLElement>(
                                "[data-font-preview-cell]"
                              );
                            scheduleHoveredUsage({
                              fontName: f.name,
                              usages,
                              totalCount: totalUsageCount,
                              rect: rowRect,
                              anchorRect: previewEl?.getBoundingClientRect() ?? rowRect,
                              meta: buildHoverMeta(
                                f.name,
                                matchedLib,
                                lic,
                                f.licenseNote,
                                f.isInstalled || f.status === "installed"
                              ),
                            });
                          }}
                          onMouseLeave={clearHoveredUsage}
                          className={cn(
                            "group grid grid-cols-[36px_minmax(0,1fr)_126px_112px] min-h-[60px] items-center gap-3 px-6 py-2.5 transition-all duration-200 hover:bg-surface/55",
                            isRowPreviewPending(matchedLib) &&
                              "bg-muted/50 grayscale opacity-60",
                            isChecked && "bg-primary/[0.06] hover:bg-primary/10",
                            canCopyRow && "cursor-pointer"
                          )}
                        >
                          <span
                            className="flex items-center justify-center"
                            onClick={(e) => e.stopPropagation()}
                          >
                            <input
                              type="checkbox"
                              checked={isChecked}
                              onChange={() => {}}
                              onClick={(e) =>
                                toggleRowSelected(
                                  f.name,
                                  idx,
                                  displayedAppFonts.map((x) => x.name),
                                  e.shiftKey
                                )
                              }
                              className="h-3.5 w-3.5 accent-[hsl(var(--primary))]"
                            />
                          </span>
                          <div data-font-preview-cell className="min-w-0">
                            <div
                              style={
                                realFontFamily
                                  ? { fontFamily: realFontFamily }
                                  : undefined
                              }
                              className={cn(
                                "truncate text-foreground leading-snug",
                                realFontFamily
                                  ? "text-[18px] font-normal"
                                  : "font-mono text-[15px] font-medium"
                              )}
                            >
                              {f.name}
                            </div>
                            {f.matchedDisplayName && f.matchedDisplayName !== f.name && (
                              <div className="truncate text-[12px] text-muted-foreground">
                                {f.matchedDisplayName}
                              </div>
                            )}
                          </div>
                          <div className="flex items-center gap-1 min-w-0">
                            <SearchOverviewTriggerButton
                              overviewEnabled={Boolean(onHoverSearchFontName)}
                              title={`${t("resolve.searchFontBtn", { name: f.name })} · ${t("search.ctrlHint")}`}
                              onClick={(e) => {
                                e.stopPropagation();
                                handleSearchFont(f.name, e);
                              }}
                              onMouseEnter={(e) => {
                                if (onHoverSearchFontName) {
                                  clearHoveredUsage();
                                  onHoverSearchFontName(
                                    f.name,
                                    e.currentTarget.getBoundingClientRect()
                                  );
                                }
                              }}
                              onMouseLeave={() => {
                                if (onHoverSearchFontName) cancelSearchOverviewHover();
                              }}
                              iconClassName="h-3.5 w-3.5"
                              className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-md text-muted-foreground opacity-0 pointer-events-none transition-opacity hover:bg-accent hover:text-foreground group-hover:opacity-100 group-hover:pointer-events-auto focus-visible:opacity-100 focus-visible:pointer-events-auto"
                            />
                            <span
                              title={lic.hint}
                              className={cn(
                                "truncate",
                                lic.unknown
                                  ? "inline-flex items-center text-[11.5px] font-normal text-muted-foreground/45"
                                  : "inline-flex items-center rounded-md px-2 py-0.5 text-[12px] font-medium",
                                !lic.unknown && lic.cls
                              )}
                            >
                              {lic.label}
                            </span>
                          </div>
                          <div className="flex h-7 items-center justify-end gap-1.5">
                            <span
                              className={cn(
                                "inline-flex items-center gap-1.5",
                                (canResolveRow || canCopyRow) && "group-hover:hidden",
                                isBusy && "hidden"
                              )}
                            >
                              <span
                                className={cn(
                                  "h-1.5 w-1.5 rounded-full shrink-0",
                                  dotClass(f)
                                )}
                              />
                              <span className={cn("text-[12px] font-medium", statusTextClass(f))}>
                                {chipStatusHint(f)}
                              </span>
                            </span>
                            {canResolveRow && (
                              <button
                                type="button"
                                disabled={Boolean(resolvingSingleName)}
                                onClick={(e) => {
                                  e.stopPropagation();
                                  void handleResolveSingleFont(f.name);
                                }}
                                className={cn(
                                  "h-7 items-center gap-1 whitespace-nowrap rounded-md px-2 text-[12px] font-medium transition-colors",
                                  isBusy ? "inline-flex" : "hidden group-hover:inline-flex",
                                  f.status === "missing_matched_cloud"
                                    ? "bg-amber-500/15 text-amber-700 dark:text-amber-400 hover:bg-amber-500/25"
                                    : "bg-sky-500/15 text-sky-600 dark:text-sky-400 hover:bg-sky-500/25"
                                )}
                              >
                                {isBusy ? (
                                  <Loader2 className="h-3 w-3 animate-spin" />
                                ) : f.status === "missing_matched_cloud" ? (
                                  <Download className="h-3 w-3" />
                                ) : (
                                  <Sparkles className="h-3 w-3" />
                                )}
                                <span>
                                  {f.status === "missing_matched_cloud"
                                    ? t("resolve.quickDownload")
                                    : installMode === "activate"
                                      ? t("resolve.quickActivate")
                                      : t("resolve.quickInstall")}
                                </span>
                              </button>
                            )}
                            {canCopyRow && (
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  void handleCopyFontName(f.name);
                                }}
                                className="hidden group-hover:inline-flex h-7 items-center gap-1 whitespace-nowrap rounded-md bg-surface px-2 text-[12px] font-medium text-muted-foreground hover:bg-background hover:text-foreground transition-colors"
                              >
                                <Copy className="h-3 w-3" />
                                <span>{t("resolve.quickCopyName")}</span>
                              </button>
                            )}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>
              ) : (
                <div className="flex-1 flex items-center justify-center text-center text-[12px] text-muted-foreground px-6">
                  {activeAppResult.missingFontNames.length === 0 &&
                  activeFilterMode === "missing"
                    ? t("resolve.allInstalledHint")
                    : t("resolve.emptyFiltered")}
                </div>
              )}
            </div>
          )}

          {/* Case C: Multi-Design Document Results (Flat Edge-to-Edge 2-Pane) */}
          {!activeAppResult && docEntries.length > 0 && (
            <div
              className={cn(
                "flex-1 min-h-0 flex flex-col transition-colors",
                docDragging && "bg-primary/5"
              )}
            >
              {docEntries.length > 1 ? (
                /* Flat 2-Pane Split: Resizable Left Sidebar (All + Per-Document) | Right Tabular Font List */
                <div className="flex-1 min-h-0 flex overflow-hidden">
                  <aside
                    style={{ width: asideWidth }}
                    className="shrink-0 flex flex-col bg-surface/35"
                  >
                    <button
                      type="button"
                      title={t("resolve.allDocsDedupHint")}
                      onClick={() => {
                        setSelectedDocIndex("all");
                        clearHoveredUsage();
                      }}
                      className={cn(
                        "h-9 shrink-0 w-full flex items-center justify-between gap-2 border-b border-border/50 px-3.5 text-left text-[12px] transition-colors",
                        selectedDocIndex === "all"
                          ? "bg-primary/15 text-primary font-medium"
                          : "bg-surface/55 text-foreground/85 hover:bg-surface/80"
                      )}
                    >
                      <div className="flex items-center gap-2 min-w-0">
                        <Layers className="h-3.5 w-3.5 shrink-0" />
                        <span className="truncate">{t("resolve.allDocs")}</span>
                      </div>
                      <span
                        className={cn(
                          "shrink-0 rounded-md px-1.5 py-px font-mono text-[12px] tabular-nums",
                          selectedDocIndex === "all"
                            ? "bg-primary/20 text-primary"
                            : "bg-background/80 text-muted-foreground"
                        )}
                      >
                        {docFontRows.length}
                      </span>
                    </button>

                    <div className="flex-1 min-h-0 overflow-y-auto p-2 space-y-1">
                      {docEntries.map((entry, idx) => {
                        const active = selectedDocIndex === idx;
                        const linkedHighlight =
                          !active && hoveredSources.includes(entry.fileName);
                        const stat = docStatsByIndex[idx] || {
                          total: entry.fontNames.length,
                          missing: entry.fontNames.length,
                        };
                        return (
                          <div
                            key={`${entry.fileName}-${idx}`}
                            role="button"
                            tabIndex={0}
                            onClick={() => {
                              setSelectedDocIndex(idx);
                              clearHoveredUsage();
                            }}
                            onKeyDown={(e) => {
                              if (e.key === "Enter" || e.key === " ") {
                                e.preventDefault();
                                setSelectedDocIndex(idx);
                                clearHoveredUsage();
                              }
                            }}
                            title={`${entry.path || entry.fileName} (${stat.total} 款，缺 ${stat.missing} 款)`}
                            className={cn(
                              "group flex min-h-[36px] items-center justify-between gap-1.5 rounded-lg px-2.5 py-1.5 text-[12px] cursor-pointer transition-all select-none",
                              active
                                ? "bg-primary/15 text-primary font-medium ring-1 ring-primary/25 shadow-sm"
                                : linkedHighlight
                                  ? "bg-primary/10 text-primary ring-1 ring-primary/20"
                                  : "text-foreground/85 hover:bg-background/80"
                            )}
                          >
                            <div className="flex items-center gap-2 min-w-0 flex-1">
                              <TargetAppIcon
                                kind={inferAppKindFromFileName(entry.fileName)}
                              />
                              <span className="truncate">{entry.fileName}</span>
                            </div>
                            <button
                              type="button"
                              aria-label={t("resolve.clearDocs")}
                              onClick={(e) => {
                                e.stopPropagation();
                                handleRemoveDocEntry(idx);
                              }}
                              className="hidden group-hover:inline-flex focus-visible:inline-flex h-5 w-5 shrink-0 items-center justify-center rounded text-muted-foreground/70 hover:bg-destructive/15 hover:text-destructive transition-colors"
                            >
                              <X className="h-3.5 w-3.5" />
                            </button>
                          </div>
                        );
                      })}
                    </div>
                  </aside>

                  {/* Resizable Vertical Splitter */}
                  <div
                    role="separator"
                    aria-orientation="vertical"
                    aria-label={t("resolve.resizeSidebarHint")}
                    title={t("resolve.resizeSidebarHint")}
                    data-resize-handle="resolve-aside"
                    onMouseDown={(e) => {
                      e.preventDefault();
                      asideDragRef.current = {
                        startX: e.clientX,
                        startWidth: asideWidth,
                      };
                      setResizingAside(true);
                    }}
                    onDoubleClick={() => {
                      setAsideWidth(ASIDE_DEFAULT_WIDTH);
                      if (typeof window !== "undefined") {
                        window.localStorage.setItem(
                          ASIDE_WIDTH_STORAGE_KEY,
                          String(ASIDE_DEFAULT_WIDTH)
                        );
                      }
                    }}
                    className="group relative z-10 -ml-[2px] -mr-[2px] flex w-[5px] shrink-0 cursor-col-resize select-none items-center justify-center"
                  >
                    <div
                      className={cn(
                        "h-full w-px transition-colors",
                        resizingAside
                          ? "bg-primary w-[2px]"
                          : "bg-border/50 group-hover:bg-primary/70 group-hover:w-[2px]"
                      )}
                    />
                  </div>

                  {/* Right Pane: Flat Tabular Font List */}
                  <div className="flex-1 min-w-0 flex flex-col overflow-hidden">
                    {visibleDocRows.length > 0 ? (
                      <>
                        {renderSelectionBar()}
                        <div className="h-9 shrink-0 grid grid-cols-[36px_minmax(0,1fr)_126px_112px] items-center gap-3 border-b border-border/50 bg-surface/55 px-5 text-[12px] font-medium text-muted-foreground select-none">
                          <span className="flex items-center justify-center">
                            <input
                              type="checkbox"
                              checked={
                                visibleDocRows.length > 0 &&
                                visibleDocRows.every((r) => selectedNames.has(r.name))
                              }
                              onChange={() =>
                                toggleSelectAllRows(visibleDocRows.map((r) => r.name))
                              }
                              className="h-3.5 w-3.5 accent-[hsl(var(--primary))]"
                            />
                          </span>
                          <span>{t("resolve.colFont")}</span>
                          <span className="pl-7">{t("resolve.colLicense")}</span>
                          <span className="text-right">{t("resolve.colStatus")}</span>
                        </div>
                        <div
                          onScroll={clearHoveredUsage}
                          onMouseLeave={() => {
                            setHoveredSources([]);
                            clearHoveredUsage();
                          }}
                          className="flex-1 min-h-0 overflow-y-auto divide-y divide-border/40"
                        >
                          {visibleDocRows.map((row, idx) => {
                            const matchedItem = row.matchedItem;
                            const displayFont = row.displayFont;
                            const realFontFamily = resolveRealFontFamily(row.name, {
                              allowSystemProbe: true,
                              matchedFont: displayFont,
                            });
                            const liveStatus = liveDocStatusMeta(row.live.status);
                            const lic = resolveRowLicense(
                              displayFont?.licenseTier,
                              row.name,
                              row.live.status === "installed"
                            );
                            const isBusy = resolvingSingleName === row.name;
                            const isChecked = selectedNames.has(row.name);
                            const canResolveRow =
                              !matchedItem &&
                              (row.live.status === "missing_matched_local" ||
                                row.live.status === "missing_matched_cloud");
                            const canCopyRow =
                              (!matchedItem && row.live.status === "pending") ||
                              matchedItem?.status === "not_found";
                            const canBingSearch =
                              !displayFont &&
                              (row.live.status === "pending" ||
                                matchedItem?.status === "not_found");
                            return (
                              <div
                                key={`${row.name}-${idx}`}
                                onMouseEnter={(e) => {
                                  const rowRect = e.currentTarget.getBoundingClientRect();
                                  const previewEl =
                                    e.currentTarget.querySelector<HTMLElement>(
                                      "[data-font-preview-cell]"
                                    );
                                  setHoveredSources(row.sources);
                                  scheduleHoveredUsage({
                                    fontName: row.name,
                                    usages: row.usages,
                                    totalCount: row.usageCount,
                                    rect: rowRect,
                                    anchorRect:
                                      previewEl?.getBoundingClientRect() ?? rowRect,
                                    meta: buildHoverMeta(
                                      row.name,
                                      displayFont,
                                      lic,
                                      null,
                                      row.live.status === "installed"
                                    ),
                                  });
                                }}
                                onMouseLeave={() => {
                                  setHoveredSources([]);
                                  clearHoveredUsage();
                                }}
                                onClick={(e) => {
                                  if (e.ctrlKey || e.metaKey || e.shiftKey) {
                                    toggleRowSelected(
                                      row.name,
                                      idx,
                                      visibleDocRows.map((r) => r.name),
                                      e.shiftKey
                                    );
                                    return;
                                  }
                                  if (displayFont && onSelectFont) {
                                    onSelectFont(displayFont);
                                  } else if (canBingSearch) {
                                    handleSearchFont(row.name, e);
                                  }
                                }}
                                className={cn(
                                  "group grid grid-cols-[36px_minmax(0,1fr)_126px_112px] min-h-[60px] items-center gap-3 px-5 py-2.5 transition-all duration-200 hover:bg-surface/55",
                                  isRowPreviewPending(displayFont) &&
                                    "bg-muted/50 grayscale opacity-60",
                                  isChecked && "bg-primary/[0.06] hover:bg-primary/10",
                                  ((displayFont && onSelectFont) ||
                                    canBingSearch) &&
                                    "cursor-pointer"
                                )}
                              >
                                <span
                                  className="flex items-center justify-center"
                                  onClick={(e) => e.stopPropagation()}
                                >
                                  <input
                                    type="checkbox"
                                    checked={isChecked}
                                    onChange={() => {}}
                                    onClick={(e) =>
                                      toggleRowSelected(
                                        row.name,
                                        idx,
                                        visibleDocRows.map((r) => r.name),
                                        e.shiftKey
                                      )
                                    }
                                    className="h-3.5 w-3.5 accent-[hsl(var(--primary))]"
                                  />
                                </span>
                                <div data-font-preview-cell className="min-w-0">
                                  <div
                                    style={
                                      realFontFamily
                                        ? { fontFamily: realFontFamily }
                                        : undefined
                                    }
                                    className={cn(
                                      "truncate text-foreground leading-snug",
                                      realFontFamily
                                        ? "text-[18px] font-normal"
                                        : "font-mono text-[15px] font-medium"
                                    )}
                                  >
                                    {row.name}
                                  </div>
                                  {displayFont?.displayName &&
                                    displayFont.displayName !== row.name && (
                                      <div className="truncate text-[12px] text-muted-foreground">
                                        {displayFont.displayName}
                                      </div>
                                    )}
                                </div>
                                <div className="flex items-center gap-1 min-w-0">
                                  <SearchOverviewTriggerButton
                                    overviewEnabled={Boolean(onHoverSearchFontName)}
                                    title={`${t("resolve.searchFontBtn", { name: row.name })} · ${t("search.ctrlHint")}`}
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      handleSearchFont(row.name, e);
                                    }}
                                    onMouseEnter={(e) => {
                                      if (onHoverSearchFontName) {
                                        clearHoveredUsage();
                                        onHoverSearchFontName(
                                          row.name,
                                          e.currentTarget.getBoundingClientRect()
                                        );
                                      }
                                    }}
                                    onMouseLeave={() => {
                                      if (onHoverSearchFontName) cancelSearchOverviewHover();
                                    }}
                                    iconClassName="h-3.5 w-3.5"
                                    className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-md text-muted-foreground opacity-0 pointer-events-none transition-opacity hover:bg-accent hover:text-foreground group-hover:opacity-100 group-hover:pointer-events-auto focus-visible:opacity-100 focus-visible:pointer-events-auto"
                                  />
                                  <span
                                    title={lic.hint}
                                    className={cn(
                                      "truncate",
                                      lic.unknown
                                        ? "inline-flex items-center text-[11.5px] font-normal text-muted-foreground/45"
                                        : "inline-flex items-center rounded-md px-1.5 py-0.5 text-[12px] font-medium",
                                      !lic.unknown && lic.cls
                                    )}
                                  >
                                    {lic.label}
                                  </span>
                                </div>
                                <div className="flex h-7 items-center justify-end">
                                  {matchedItem ? (
                                    <span
                                      className={cn(
                                        "shrink-0 rounded border px-1.5 py-0.5 text-[12px] font-medium",
                                        canCopyRow && "group-hover:hidden",
                                        statusBadge(matchedItem.status)
                                      )}
                                    >
                                      {statusLabel(matchedItem.status)}
                                    </span>
                                  ) : (
                                    <span
                                      className={cn(
                                        "inline-flex items-center gap-1.5 text-[12px] font-medium",
                                        (canResolveRow || canCopyRow) && "group-hover:hidden",
                                        isBusy && "hidden",
                                        liveStatus.textCls
                                      )}
                                    >
                                      <span
                                        className={cn(
                                          "h-1.5 w-1.5 rounded-full shrink-0",
                                          liveStatus.dotCls
                                        )}
                                      />
                                      <span>{liveStatus.label}</span>
                                    </span>
                                  )}
                                  {canResolveRow && (
                                    <button
                                      type="button"
                                      disabled={Boolean(resolvingSingleName)}
                                      onClick={(e) => {
                                        e.stopPropagation();
                                        void handleResolveSingleFont(row.name);
                                      }}
                                      className={cn(
                                        "h-7 items-center gap-1 whitespace-nowrap rounded-md px-2 text-[12px] font-medium transition-colors",
                                        isBusy ? "inline-flex" : "hidden group-hover:inline-flex",
                                        row.live.status === "missing_matched_cloud"
                                          ? "bg-amber-500/15 text-amber-700 dark:text-amber-400 hover:bg-amber-500/25"
                                          : "bg-sky-500/15 text-sky-600 dark:text-sky-400 hover:bg-sky-500/25"
                                      )}
                                    >
                                      {isBusy ? (
                                        <Loader2 className="h-3 w-3 animate-spin" />
                                      ) : row.live.status === "missing_matched_cloud" ? (
                                        <Download className="h-3 w-3" />
                                      ) : (
                                        <Sparkles className="h-3 w-3" />
                                      )}
                                      <span>
                                        {row.live.status === "missing_matched_cloud"
                                          ? t("resolve.quickDownload")
                                          : installMode === "activate"
                                            ? t("resolve.quickActivate")
                                            : t("resolve.quickInstall")}
                                      </span>
                                    </button>
                                  )}
                                  {canCopyRow && (
                                    <button
                                      type="button"
                                      onClick={(e) => {
                                        e.stopPropagation();
                                        void handleCopyFontName(row.name);
                                      }}
                                      className="hidden group-hover:inline-flex h-7 items-center gap-1 whitespace-nowrap rounded-md bg-surface px-2 text-[12px] font-medium text-muted-foreground hover:bg-background hover:text-foreground transition-colors"
                                    >
                                      <Copy className="h-3 w-3" />
                                      <span>{t("resolve.quickCopyName")}</span>
                                    </button>
                                  )}
                                </div>
                              </div>
                            );
                          })}
                        </div>
                      </>
                    ) : (
                      <div className="flex-1 flex items-center justify-center text-xs text-muted-foreground">
                        {docFilterMode === "missing" && allDocScopeRows.length > 0
                          ? t("resolve.allInstalledHint")
                          : docFilterMode !== "all"
                            ? t("resolve.emptyFiltered")
                            : t("resolve.docEmpty", {
                                name:
                                  selectedDocIndex !== "all"
                                    ? docEntries[selectedDocIndex]?.fileName || ""
                                    : "",
                              })}
                      </div>
                    )}
                  </div>
                </div>
              ) : visibleDocRows.length > 0 ? (
                /* Single Document View: Flat Edge-to-Edge Tabular List */
                <div className="flex-1 min-h-0 flex flex-col overflow-hidden">
                  {renderSelectionBar()}
                  <div className="h-9 shrink-0 grid grid-cols-[36px_minmax(0,1fr)_126px_112px] items-center gap-3 border-b border-border/50 bg-surface/55 px-6 text-[12px] font-medium text-muted-foreground select-none">
                    <span className="flex items-center justify-center">
                      <input
                        type="checkbox"
                        checked={
                          visibleDocRows.length > 0 &&
                          visibleDocRows.every((r) => selectedNames.has(r.name))
                        }
                        onChange={() =>
                          toggleSelectAllRows(visibleDocRows.map((r) => r.name))
                        }
                        className="h-3.5 w-3.5 accent-[hsl(var(--primary))]"
                      />
                    </span>
                    <span>{t("resolve.colFont")}</span>
                    <span className="pl-7">{t("resolve.colLicense")}</span>
                    <span className="text-right">{t("resolve.colStatus")}</span>
                  </div>
                  <div
                    onScroll={clearHoveredUsage}
                    onMouseLeave={clearHoveredUsage}
                    className="flex-1 min-h-0 overflow-y-auto divide-y divide-border/40"
                  >
                    {visibleDocRows.map((row, idx) => {
                      const matchedItem = row.matchedItem;
                      const displayFont = row.displayFont;
                      const realFontFamily = resolveRealFontFamily(row.name, {
                        allowSystemProbe: true,
                        matchedFont: displayFont,
                      });
                      const liveStatus = liveDocStatusMeta(row.live.status);
                      const lic = resolveRowLicense(
                        displayFont?.licenseTier,
                        row.name,
                        row.live.status === "installed"
                      );
                      const isBusy = resolvingSingleName === row.name;
                      const isChecked = selectedNames.has(row.name);
                      const canResolveRow =
                        !matchedItem &&
                        (row.live.status === "missing_matched_local" ||
                          row.live.status === "missing_matched_cloud");
                      const canCopyRow =
                        (!matchedItem && row.live.status === "pending") ||
                        matchedItem?.status === "not_found";
                      const canBingSearch =
                        !displayFont &&
                        (row.live.status === "pending" ||
                          matchedItem?.status === "not_found");
                      return (
                        <div
                          key={`${row.name}-${idx}`}
                          onMouseEnter={(e) => {
                            const rowRect = e.currentTarget.getBoundingClientRect();
                            const previewEl =
                              e.currentTarget.querySelector<HTMLElement>(
                                "[data-font-preview-cell]"
                              );
                            scheduleHoveredUsage({
                              fontName: row.name,
                              usages: row.usages,
                              totalCount: row.usageCount,
                              rect: rowRect,
                              anchorRect: previewEl?.getBoundingClientRect() ?? rowRect,
                              meta: buildHoverMeta(
                                row.name,
                                displayFont,
                                lic,
                                null,
                                row.live.status === "installed"
                              ),
                            });
                          }}
                          onMouseLeave={clearHoveredUsage}
                          onClick={(e) => {
                            if (e.ctrlKey || e.metaKey || e.shiftKey) {
                              toggleRowSelected(
                                row.name,
                                idx,
                                visibleDocRows.map((r) => r.name),
                                e.shiftKey
                              );
                              return;
                            }
                            if (displayFont && onSelectFont) {
                              onSelectFont(displayFont);
                            } else if (canBingSearch) {
                              handleSearchFont(row.name, e);
                            }
                          }}
                          className={cn(
                            "group grid grid-cols-[36px_minmax(0,1fr)_126px_112px] min-h-[60px] items-center gap-3 px-6 py-2.5 transition-all duration-200 hover:bg-surface/55",
                            isRowPreviewPending(displayFont) &&
                              "bg-muted/50 grayscale opacity-60",
                            isChecked && "bg-primary/[0.06] hover:bg-primary/10",
                            ((displayFont && onSelectFont) || canBingSearch) &&
                              "cursor-pointer"
                          )}
                        >
                          <span
                            className="flex items-center justify-center"
                            onClick={(e) => e.stopPropagation()}
                          >
                            <input
                              type="checkbox"
                              checked={isChecked}
                              onChange={() => {}}
                              onClick={(e) =>
                                toggleRowSelected(
                                  row.name,
                                  idx,
                                  visibleDocRows.map((r) => r.name),
                                  e.shiftKey
                                )
                              }
                              className="h-3.5 w-3.5 accent-[hsl(var(--primary))]"
                            />
                          </span>
                          <div data-font-preview-cell className="min-w-0">
                            <div
                              style={
                                realFontFamily
                                  ? { fontFamily: realFontFamily }
                                  : undefined
                              }
                              className={cn(
                                "truncate text-foreground leading-snug",
                                realFontFamily
                                  ? "text-[18px] font-normal"
                                  : "font-mono text-[15px] font-medium"
                              )}
                            >
                              {row.name}
                            </div>
                            {displayFont?.displayName &&
                              displayFont.displayName !== row.name && (
                                <div className="truncate text-[12px] text-muted-foreground">
                                  {displayFont.displayName}
                                </div>
                              )}
                          </div>
                          <div className="flex items-center gap-1 min-w-0">
                            <SearchOverviewTriggerButton
                              overviewEnabled={Boolean(onHoverSearchFontName)}
                              title={`${t("resolve.searchFontBtn", { name: row.name })} · ${t("search.ctrlHint")}`}
                              onClick={(e) => {
                                e.stopPropagation();
                                handleSearchFont(row.name, e);
                              }}
                              onMouseEnter={(e) => {
                                if (onHoverSearchFontName) {
                                  clearHoveredUsage();
                                  onHoverSearchFontName(
                                    row.name,
                                    e.currentTarget.getBoundingClientRect()
                                  );
                                }
                              }}
                              onMouseLeave={() => {
                                if (onHoverSearchFontName) cancelSearchOverviewHover();
                              }}
                              iconClassName="h-3.5 w-3.5"
                              className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-md text-muted-foreground opacity-0 pointer-events-none transition-opacity hover:bg-accent hover:text-foreground group-hover:opacity-100 group-hover:pointer-events-auto focus-visible:opacity-100 focus-visible:pointer-events-auto"
                            />
                            <span
                              title={lic.hint}
                              className={cn(
                                "truncate",
                                lic.unknown
                                  ? "inline-flex items-center text-[11.5px] font-normal text-muted-foreground/45"
                                  : "inline-flex items-center rounded-md px-1.5 py-0.5 text-[12px] font-medium",
                                !lic.unknown && lic.cls
                              )}
                            >
                              {lic.label}
                            </span>
                          </div>
                          <div className="flex h-7 items-center justify-end">
                            {matchedItem ? (
                              <span
                                className={cn(
                                  "shrink-0 rounded border px-1.5 py-0.5 text-[12px] font-medium",
                                  canCopyRow && "group-hover:hidden",
                                  statusBadge(matchedItem.status)
                                )}
                              >
                                {statusLabel(matchedItem.status)}
                              </span>
                            ) : (
                              <span
                                className={cn(
                                  "inline-flex items-center gap-1.5 text-[12px] font-medium",
                                  (canResolveRow || canCopyRow) && "group-hover:hidden",
                                  isBusy && "hidden",
                                  liveStatus.textCls
                                )}
                              >
                                <span
                                  className={cn(
                                    "h-1.5 w-1.5 rounded-full shrink-0",
                                    liveStatus.dotCls
                                  )}
                                />
                                <span>{liveStatus.label}</span>
                              </span>
                            )}
                            {canResolveRow && (
                              <button
                                type="button"
                                disabled={Boolean(resolvingSingleName)}
                                onClick={(e) => {
                                  e.stopPropagation();
                                  void handleResolveSingleFont(row.name);
                                }}
                                className={cn(
                                  "h-7 items-center gap-1 whitespace-nowrap rounded-md px-2 text-[12px] font-medium transition-colors",
                                  isBusy ? "inline-flex" : "hidden group-hover:inline-flex",
                                  row.live.status === "missing_matched_cloud"
                                    ? "bg-amber-500/15 text-amber-700 dark:text-amber-400 hover:bg-amber-500/25"
                                    : "bg-sky-500/15 text-sky-600 dark:text-sky-400 hover:bg-sky-500/25"
                                )}
                              >
                                {isBusy ? (
                                  <Loader2 className="h-3 w-3 animate-spin" />
                                ) : row.live.status === "missing_matched_cloud" ? (
                                  <Download className="h-3 w-3" />
                                ) : (
                                  <Sparkles className="h-3 w-3" />
                                )}
                                <span>
                                  {row.live.status === "missing_matched_cloud"
                                    ? t("resolve.quickDownload")
                                    : installMode === "activate"
                                      ? t("resolve.quickActivate")
                                      : t("resolve.quickInstall")}
                                </span>
                              </button>
                            )}
                            {canCopyRow && (
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  void handleCopyFontName(row.name);
                                }}
                                className="hidden group-hover:inline-flex h-7 items-center gap-1 whitespace-nowrap rounded-md bg-surface px-2 text-[12px] font-medium text-muted-foreground hover:bg-background hover:text-foreground transition-colors"
                              >
                                <Copy className="h-3 w-3" />
                                <span>{t("resolve.quickCopyName")}</span>
                              </button>
                            )}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>
              ) : (
                <div className="flex-1 flex items-center justify-center text-xs text-muted-foreground px-6">
                  {docFilterMode === "missing" && allDocScopeRows.length > 0
                    ? t("resolve.allInstalledHint")
                    : docFilterMode !== "all"
                      ? t("resolve.emptyFiltered")
                      : docBanner}
                </div>
              )}
            </div>
          )}

          {/* Package Result Banner */}
          {packageReport && (
            <div className="shrink-0 mx-6 my-2.5 space-y-1.5 rounded-xl bg-emerald-500/10 px-3.5 py-2.5 text-[12px]">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-1.5 min-w-0 text-emerald-600 dark:text-emerald-400 font-medium">
                  <CheckCircle2 className="h-3.5 w-3.5 shrink-0" />
                  <span className="truncate">
                    {t("package.doneSummary", {
                      count: packageReport.packagedCount,
                      size: formatBytes(packageReport.totalBytes),
                      dir: packageReport.targetDir,
                    })}
                  </span>
                </div>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={() => {
                    revealInExplorer(packageReport.targetDir).catch((err) =>
                      onNotify(String(err))
                    );
                  }}
                  className="h-6 gap-1 px-2 text-[12px] shrink-0"
                >
                  <FolderOpen className="h-3 w-3" />
                  <span>{t("package.openFolder")}</span>
                </Button>
              </div>
              {packageReport.missingNames.length > 0 && (
                <div className="text-amber-700 dark:text-amber-400">
                  {t("package.missingNote", {
                    count: packageReport.missingNames.length,
                    names: packageReport.missingNames.join(", "),
                  })}
                </div>
              )}
            </div>
          )}

          {/* Resolve Result List */}
          {report && (
            <div className="shrink-0 space-y-2 border-t border-border/50 px-6 py-2.5">
              <div className="flex items-center justify-between text-[12px] text-muted-foreground">
                <span>
                  {t("resolve.doneSummary", {
                    matched: report.matched,
                    total: report.total,
                    installed: report.installedOrActivated,
                  })}
                </span>
                <span className="font-mono">
                  ↓ {report.downloaded} · ✕ {report.notFound}
                </span>
              </div>

              <div className="max-h-36 overflow-y-auto space-y-1.5 pr-1">
                {report.items.map((item, idx) => (
                  <div
                    key={`${item.requestedName}-${idx}`}
                    title={
                      item.status === "not_found"
                        ? t("resolve.clickToBingSearch", {
                            name: item.requestedName,
                          })
                        : undefined
                    }
                    onClick={(e) => {
                      if (item.font && onSelectFont) {
                        onSelectFont(item.font);
                      } else if (item.status === "not_found") {
                        handleSearchFont(item.requestedName, e);
                      }
                    }}
                    className={cn(
                      "rounded-lg bg-surface/65 px-3 py-2 space-y-1 transition-colors",
                      (item.font && onSelectFont) || item.status === "not_found"
                        ? "cursor-pointer hover:bg-surface"
                        : ""
                    )}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-1.5 min-w-0">
                        {item.status === "not_found" ? (
                          <SearchX className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
                        ) : (
                          <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-emerald-500" />
                        )}
                        <span className="truncate font-mono font-medium text-foreground">
                          {item.requestedName}
                        </span>
                      </div>
                      <span
                        className={cn(
                          "shrink-0 rounded border px-1.5 py-0.5 text-[12px] font-medium",
                          statusBadge(item.status)
                        )}
                      >
                        {statusLabel(item.status)}
                      </span>
                    </div>

                    <div className="flex flex-wrap items-center justify-between gap-2 text-[12px] text-muted-foreground">
                      <span>{item.message}</span>
                      {item.matchedBy && (
                        <span className="rounded bg-background/80 px-1.5 py-px font-mono text-[12px] text-primary">
                          {item.matchedBy}
                        </span>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>

        {/* Clean Single-Row Sticky Footer with Filter + Split Buttons */}
        <div className="shrink-0 border-t border-border/60 bg-surface/60 px-4 py-2.5 flex items-center justify-between gap-2 text-xs">
          {activeAppResult || docEntries.length > 0 ? (
            (() => {
              const isApp = Boolean(activeAppResult);
              const filterMode = isApp ? activeFilterMode : docFilterMode;
              const setFilter = isApp ? handleSwitchFilterMode : setDocFilterMode;
              const allCount = isApp
                ? dedupeNames(activeAppResult!.allFontNames).length
                : allDocScopeRows.length;
              const missingCount = isApp
                ? activeAppResult!.missingFontNames.length
                : docMissingCount;
              const summary = isApp ? riskSummary : docRiskSummary;
              const auditTitle = `${t("resolve.riskAuditTitle")} · ${t("resolve.riskSafe", { count: summary.safe })} · ${t("resolve.riskCheck", { count: summary.check })} · ${t("resolve.riskRestricted", { count: summary.restricted })}`;

              return (
                <div className="flex items-center gap-2 min-w-0">
                  <div className="inline-flex items-center rounded-lg border border-border/60 bg-background/80 p-0.5 text-[12px] shrink-0">
                    <button
                      type="button"
                      onClick={() => setFilter("all")}
                      className={cn(
                        "rounded-md px-2 py-0.5 transition-colors whitespace-nowrap",
                        filterMode === "all"
                          ? "bg-surface font-medium text-foreground shadow-sm"
                          : "text-muted-foreground hover:text-foreground"
                      )}
                    >
                      {t("resolve.filterAllShort", { count: allCount })}
                    </button>
                    <button
                      type="button"
                      onClick={() => setFilter("missing")}
                      className={cn(
                        "rounded-md px-2 py-0.5 transition-colors whitespace-nowrap",
                        filterMode === "missing"
                          ? "bg-surface font-medium text-foreground shadow-sm"
                          : "text-muted-foreground hover:text-foreground"
                      )}
                    >
                      {t("resolve.filterMissingShort", { count: missingCount })}
                    </button>
                    {summary.restricted > 0 && (
                      <button
                        type="button"
                        onClick={() => setFilter("restricted")}
                        className={cn(
                          "inline-flex items-center gap-1 rounded-md px-2 py-0.5 transition-colors whitespace-nowrap",
                          filterMode === "restricted"
                            ? "bg-surface font-medium text-rose-600 dark:text-rose-400 shadow-sm"
                            : "text-muted-foreground hover:text-foreground"
                        )}
                      >
                        <span className="h-1.5 w-1.5 rounded-full bg-rose-500 shrink-0" />
                        <span>
                          {t("resolve.filterRestricted", {
                            count: summary.restricted,
                          })}
                        </span>
                      </button>
                    )}
                  </div>

                  {(summary.safe > 0 || summary.check > 0) && (
                    <>
                      <span className="h-3.5 w-px bg-border/70 shrink-0" />
                      <div
                        title={auditTitle}
                        className="flex items-center gap-2 text-[12px] text-muted-foreground tabular-nums truncate"
                      >
                        {summary.safe > 0 && (
                          <span className="inline-flex items-center gap-1 whitespace-nowrap">
                            <span className="h-1.5 w-1.5 rounded-full bg-emerald-500 shrink-0" />
                            <span>
                              {t("resolve.riskSafeShort", {
                                count: summary.safe,
                              })}
                            </span>
                          </span>
                        )}
                        {summary.check > 0 && (
                          <span className="inline-flex items-center gap-1 font-medium text-amber-800 dark:text-amber-400 whitespace-nowrap">
                            <span className="h-1.5 w-1.5 rounded-full bg-amber-600 dark:bg-amber-500 shrink-0" />
                            <span>
                              {t("resolve.riskCheck", { count: summary.check })}
                            </span>
                          </span>
                        )}
                      </div>
                    </>
                  )}
                </div>
              );
            })()
          ) : (
            <div className="text-[12px] text-muted-foreground truncate">
              {installMode === "activate"
                ? t("resolve.footerHintActivate")
                : t("resolve.footerHintInstall")}
            </div>
          )}

          <div className="flex items-center gap-2 shrink-0">
            {/* Split Button 1: Package Fonts */}
            <div ref={packOptsRef} className="relative">
              <div className="inline-flex items-stretch rounded-lg border border-border bg-background shadow-sm">
                <button
                  type="button"
                  disabled={packaging || packageFontNames.length === 0}
                  onClick={() => void handlePackageFonts()}
                  className="h-8 inline-flex items-center gap-1.5 rounded-l-lg px-2.5 text-xs font-medium whitespace-nowrap text-foreground hover:bg-accent/60 transition-colors disabled:opacity-50 disabled:pointer-events-none"
                >
                  {packaging ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <PackageCheck className="h-3.5 w-3.5" />
                  )}
                  <span>
                    {packaging
                      ? t("package.running")
                      : t("package.btnRun", { count: packageFontNames.length })}
                  </span>
                </button>
                <button
                  type="button"
                  aria-label={t("resolve.packageOptions")}
                  title={t("resolve.packageOptions")}
                  onClick={() => {
                    setInstallOptsOpen(false);
                    setPackOptsOpen((v) => !v);
                  }}
                  className={cn(
                    "h-8 w-7 inline-flex items-center justify-center rounded-r-lg border-l border-border/80 text-muted-foreground hover:bg-accent/60 hover:text-foreground transition-colors",
                    packOptsOpen && "bg-accent/60 text-foreground"
                  )}
                >
                  <ChevronDown
                    className={cn(
                      "h-3.5 w-3.5 transition-transform",
                      packOptsOpen && "rotate-180"
                    )}
                  />
                </button>
              </div>

              {packOptsOpen && (
                <div className="absolute right-0 bottom-full mb-2 z-50 w-72 rounded-xl border border-border bg-popover p-3 shadow-popover-soft space-y-2.5 text-[12px] text-popover-foreground">
                  <div className="font-medium text-foreground">
                    {t("resolve.packageOptions")}
                  </div>
                  <label className="flex items-center justify-between gap-2 text-muted-foreground">
                    <span className="shrink-0">{t("package.shortDir")}</span>
                    <input
                      type="text"
                      value={packageFolderName}
                      onChange={(e) => {
                        const val = e.target.value;
                        setCustomPackageFolderName(val === "" ? null : val);
                      }}
                      placeholder={defaultPackageFolderName}
                      className="h-7 min-w-0 flex-1 rounded-md border border-border bg-background px-2 font-mono text-[12px] text-foreground focus:border-primary focus:outline-none"
                    />
                  </label>
                  <label className="flex items-center gap-2 cursor-pointer select-none text-muted-foreground hover:text-foreground">
                    <input
                      type="checkbox"
                      checked={skipRestricted}
                      onChange={(e) => setSkipRestricted(e.target.checked)}
                      className="accent-[hsl(var(--primary))]"
                    />
                    <span>{t("package.skipRestrictedShort")}</span>
                  </label>
                  <div
                    title={destPreviewPath || undefined}
                    className="truncate border-t border-border/60 pt-2 text-[12px] text-muted-foreground"
                  >
                    {destPreviewPath
                      ? t("package.destPreview", { path: destPreviewPath })
                      : t("package.destPickHint")}
                  </div>
                </div>
              )}
            </div>

            {/* Split Button 2: Resolve & Install / Activate */}
            <div ref={installOptsRef} className="relative">
              <div className="inline-flex items-stretch rounded-lg bg-primary text-primary-foreground shadow-sm">
                <button
                  type="button"
                  onClick={handleRun}
                  disabled={running || resolveCount === 0}
                  className="h-8 inline-flex items-center gap-1.5 rounded-l-lg px-2.5 text-xs font-medium whitespace-nowrap hover:bg-primary/90 transition-colors disabled:opacity-50 disabled:pointer-events-none"
                >
                  {running ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : installMode === "activate" ? (
                    <Sparkles className="h-3.5 w-3.5" />
                  ) : (
                    <CloudDownload className="h-3.5 w-3.5" />
                  )}
                  <span>
                    {running
                      ? t("resolve.running")
                      : installMode === "activate"
                        ? t("resolve.runActivateCount", { count: resolveCount })
                        : t("resolve.runBtnCount", { count: resolveCount })}
                  </span>
                </button>
                <button
                  type="button"
                  aria-label={t("resolve.installOptions")}
                  title={t("resolve.installOptions")}
                  onClick={() => {
                    setPackOptsOpen(false);
                    setInstallOptsOpen((v) => !v);
                  }}
                  className={cn(
                    "h-8 w-7 inline-flex items-center justify-center rounded-r-lg border-l border-primary-foreground/20 hover:bg-primary/90 transition-colors",
                    installOptsOpen && "bg-primary/90"
                  )}
                >
                  <ChevronDown
                    className={cn(
                      "h-3.5 w-3.5 transition-transform",
                      installOptsOpen && "rotate-180"
                    )}
                  />
                </button>
              </div>

              {installOptsOpen && (
                <div className="absolute right-0 bottom-full mb-2 z-50 w-64 rounded-xl border border-border bg-popover p-1.5 shadow-popover-soft space-y-1 text-[12px] text-popover-foreground">
                  <button
                    type="button"
                    onClick={() => {
                      setInstallMode("activate");
                      setInstallOptsOpen(false);
                    }}
                    className={cn(
                      "w-full flex items-start justify-between gap-2 rounded-lg px-2.5 py-2 text-left transition-colors",
                      installMode === "activate"
                        ? "bg-primary/10 text-primary"
                        : "hover:bg-accent/60 text-foreground"
                    )}
                  >
                    <div className="flex items-start gap-2 min-w-0">
                      <Sparkles className="h-3.5 w-3.5 shrink-0 mt-0.5" />
                      <div className="min-w-0">
                        <div className="font-medium leading-tight">
                          {t("resolve.modeActivate")}
                        </div>
                        <div className="text-[12px] text-muted-foreground mt-0.5 leading-snug">
                          {t("resolve.modeActivateDesc")}
                        </div>
                      </div>
                    </div>
                    {installMode === "activate" && (
                      <Check className="h-3.5 w-3.5 shrink-0 mt-0.5" />
                    )}
                  </button>

                  <button
                    type="button"
                    onClick={() => {
                      setInstallMode("install");
                      setInstallOptsOpen(false);
                    }}
                    className={cn(
                      "w-full flex items-start justify-between gap-2 rounded-lg px-2.5 py-2 text-left transition-colors",
                      installMode === "install"
                        ? "bg-primary/10 text-primary"
                        : "hover:bg-accent/60 text-foreground"
                    )}
                  >
                    <div className="flex items-start gap-2 min-w-0">
                      <Download className="h-3.5 w-3.5 shrink-0 mt-0.5" />
                      <div className="min-w-0">
                        <div className="font-medium leading-tight">
                          {t("resolve.modeInstall")}
                        </div>
                        <div className="text-[12px] text-muted-foreground mt-0.5 leading-snug">
                          {t("resolve.modeInstallDesc")}
                        </div>
                      </div>
                    </div>
                    {installMode === "install" && (
                      <Check className="h-3.5 w-3.5 shrink-0 mt-0.5" />
                    )}
                  </button>
                </div>
              )}
            </div>
          </div>
        </div>
      </DialogContent>

      {open &&
        hoveredUsage &&
        (hoveredUsage.meta || hoveredUsage.usages.length > 0) &&
        typeof document !== "undefined" &&
        createPortal(
          (() => {
            const seen = new Set<string>();
            const lines: string[] = [];
            for (const u of hoveredUsage.usages) {
              const raw = (u.snippet ?? "").trim();
              if (!raw) continue;
              const line = u.hidden
                ? `${raw}（${t("resolve.usageHiddenTag")}）`
                : raw;
              if (!seen.has(line)) {
                seen.add(line);
                lines.push(line);
              }
            }
            const meta = hoveredUsage.meta;
            if (!meta && lines.length === 0) return null;

            const anchor = hoveredUsage.anchorRect || hoveredUsage.rect;
            const PAD = 10;
            const GAP = 8;
            const vw = typeof window !== "undefined" ? window.innerWidth : 1280;
            const vh = typeof window !== "undefined" ? window.innerHeight : 720;
            const maxWidth = Math.min(320, Math.max(220, Math.round(anchor.width + 40)), vw - PAD * 2);
            const left = Math.max(PAD, Math.min(anchor.left, vw - maxWidth - PAD));
            const placeBelow = anchor.top < 120 && vh - anchor.bottom > anchor.top;
            const posStyle: React.CSSProperties = placeBelow
              ? {
                  left,
                  top: Math.min(vh - PAD - 80, anchor.bottom + GAP),
                  maxWidth,
                }
              : {
                  left,
                  bottom: Math.max(PAD, vh - anchor.top + GAP),
                  maxWidth,
                };
            const usageText =
              hoveredUsage.totalCount > lines.length && lines.length < 4
                ? `${lines.join("\n")}\n…`
                : lines.join("\n");
            const sizeStr = formatHoverBytes(meta?.fileSize);

            return (
              <div
                style={posStyle}
                className="fixed z-[100] pointer-events-none w-fit min-w-[210px] space-y-1.5 rounded-xl border border-border bg-popover/98 px-3 py-2.5 text-[11.5px] shadow-xl backdrop-blur-md animate-fade-in"
              >
                <div className="font-semibold text-foreground break-all leading-snug">
                  {meta?.displayName || hoveredUsage.fontName}
                </div>
                {meta && (
                  <div className="space-y-1 text-[11px] text-muted-foreground">
                    {meta.postscriptName && meta.postscriptName !== (meta.displayName || hoveredUsage.fontName) && (
                      <div className="flex items-start gap-1.5">
                        <span className="shrink-0 opacity-75">{t("resolve.hoverPostScript")}:</span>
                        <span className="font-mono text-foreground/85 break-all">{meta.postscriptName}</span>
                      </div>
                    )}
                    <div className="flex items-start gap-1.5">
                      <span className="shrink-0 opacity-75">{t("resolve.hoverSource")}:</span>
                      <span className="text-foreground/90">
                        {meta.sourceLabel}
                        {meta.fileExt ? ` · ${meta.fileExt.toUpperCase()}` : ""}
                        {sizeStr ? ` · ${sizeStr}` : ""}
                      </span>
                    </div>
                    <div className="flex items-start gap-1.5">
                      <span className="shrink-0 opacity-75">{t("resolve.hoverLicense")}:</span>
                      <span className="text-foreground/90 break-words">
                        {meta.licenseLabel}
                        {meta.licenseNote ? `（${meta.licenseNote}）` : ""}
                      </span>
                    </div>
                    {meta.filePath && (
                      <div className="flex items-start gap-1.5">
                        <span className="shrink-0 opacity-75">{t("resolve.hoverPath")}:</span>
                        <span className="font-mono text-[10.5px] text-foreground/75 break-all line-clamp-3">
                          {meta.filePath}
                        </span>
                      </div>
                    )}
                  </div>
                )}
                {lines.length > 0 && (
                  <div className={cn("whitespace-pre-line line-clamp-4 break-words text-[11.5px] leading-relaxed text-foreground", meta && "border-t border-border/60 pt-1.5")}>
                    {usageText}
                  </div>
                )}
              </div>
            );
          })(),
          document.body
        )}
    </Dialog>
  );
};
