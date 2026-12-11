import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AlertCircle,
  Check,
  ChevronDown,
  ChevronUp,
  CloudDownload,
  Columns2,
  Copy,
  Crop,
  Crosshair,
  ExternalLink,
  ImagePlus,
  Layers,
  LayoutGrid,
  List,
  Loader2,
  Plus,
  RefreshCw,
  RotateCcw,
  ScanSearch,
  ScanText,
  SlidersHorizontal,
  Sparkles,
  Trash2,
  Type,
  Upload,
  Wand2,
  X,
} from "lucide-react";
import type {
  AiConfig,
  FontImageMatchCandidate,
  FontImageMatchReport,
  FontImageMatchScope,
  FontRecord,
  ImageMatchProgressEvent,
  OcrCharBox,
  OcrConfig,
  TargetAppInfo,
} from "../types";
import { isAiConfigured } from "../lib/ai";
import {
  acquireFontFace,
  canUsePreviewSubset,
  type FontFaceAcquireHandle,
  type FontFaceLoadResult,
} from "../lib/fontLoader";
import {
  detectCharacterBoxes,
  preprocessCropToGlyph,
  type DetectedBoxRect,
  type NormalizedCropBox,
  type PolarityMode,
  type PreprocessedGlyphResult,
} from "../lib/imageGlyphPreprocess";
import {
  applyManualLineTextToBoxes,
  buildFusedAutoBoxes,
  findBestCharForBox,
  formatOcrEngineLabel,
  isNeuralOcrEngine,
  recognizeImageSmart,
  recognizeImageWithAiFallback,
  type EnhancedOcrResult,
  type FusedAutoBox,
} from "../lib/ocr";
import { useI18n } from "../lib/i18n";
import { licenseHintKey } from "../lib/licenseHint";
import { isPublicDownloadBlocked } from "../lib/licenseReference";
import { listenEvent, matchFontsByGlyphs, openExternalUrl } from "../lib/tauri";
import { cn } from "../lib/utils";
import { resolveTargetAppDisplay, TargetAppIcon } from "./FontToolbar";
import { Button } from "./ui/button";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "./ui/dialog";

interface FontImageMatchDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  initialImageSrc: string | null;
  onConsumeInitialImage?: () => void;
  apiBaseUrl: string | null;
  compareIds: string[];
  targetApp?: TargetAppInfo;
  targetMode?: string;
  ocrConfig?: OcrConfig;
  aiConfig?: AiConfig;
  onSetPreviewText?: (text: string) => void;
  onApplyFont: (font: FontRecord) => Promise<void>;
  onToggleCompare: (fontId: string) => void;
  onLocateFont: (font: FontRecord) => void;
  onDownloadCloudFont: (font: FontRecord) => Promise<void>;
  onLibraryChanged: () => Promise<void>;
  onNotify: (msg: string) => void;
}

type DragInteraction =
  | { kind: "none" }
  | { kind: "move"; boxId: string; startX: number; startY: number; orig: NormalizedCropBox }
  | {
      kind: "resize";
      boxId: string;
      corner: "nw" | "ne" | "sw" | "se";
      startX: number;
      startY: number;
      orig: NormalizedCropBox;
    }
  | { kind: "draw"; boxId: string; anchorX: number; anchorY: number };

const MIN_BOX_SIZE = 0.008;

function findClosestGlyphAtPoint(
  glyphs: OcrCharBox[],
  nx: number,
  ny: number
): OcrCharBox | null {
  let best: OcrCharBox | null = null;
  let bestDistSq = Number.POSITIVE_INFINITY;
  for (const c of glyphs) {
    if (nx >= c.x && nx <= c.x + c.w && ny >= c.y && ny <= c.y + c.h) {
      const dx = nx - (c.x + c.w * 0.5);
      const dy = ny - (c.y + c.h * 0.5);
      const d2 = dx * dx + dy * dy;
      if (d2 < bestDistSq) {
        bestDistSq = d2;
        best = c;
      }
    }
  }
  return best;
}

function clamp01(v: number): number {
  return Math.max(0, Math.min(1, v));
}

function makeDefaultBox(index: number): NormalizedCropBox {
  const offsets = [
    { x: 0.28, y: 0.22, w: 0.24, h: 0.46 },
    { x: 0.54, y: 0.22, w: 0.22, h: 0.46 },
    { x: 0.12, y: 0.22, w: 0.22, h: 0.46 },
  ];
  const preset = offsets[index % offsets.length];
  return {
    id: `box-${Date.now()}-${index}`,
    ...preset,
    ch: "",
  };
}

function fileToDataUrl(file: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === "string") resolve(reader.result);
      else reject(new Error("读取图片失败"));
    };
    reader.onerror = () => reject(new Error("读取图片失败"));
    reader.readAsDataURL(file);
  });
}

function tierBadgeLabelKey(tier: string): string {
  switch (tier) {
    case "open_source":
      return "license.openSource";
    case "free_commercial":
      return "license.freeCommercial";
    case "purchased":
      return "license.purchased";
    case "system":
      return "license.system";
    case "restricted":
      return "license.restricted";
    default:
      return "license.commercialCheck";
  }
}

export const FontImageMatchDialog: React.FC<FontImageMatchDialogProps> = ({
  open,
  onOpenChange,
  initialImageSrc,
  onConsumeInitialImage,
  apiBaseUrl,
  compareIds,
  targetApp,
  targetMode,
  ocrConfig,
  aiConfig,
  onSetPreviewText,
  onApplyFont,
  onToggleCompare,
  onLocateFont,
  onDownloadCloudFont,
  onLibraryChanged,
  onNotify,
}) => {
  const { t, locale } = useI18n();
  const targetDisplay = resolveTargetAppDisplay(targetApp, targetMode);
  const aiReady = useMemo(() => isAiConfigured(aiConfig), [aiConfig]);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  const charInputRefs = useRef<Record<string, HTMLInputElement | null>>({});
  const composingBoxRef = useRef<Record<string, boolean>>({});
  const [draftChars, setDraftChars] = useState<Record<string, string>>({});

  const [imageSrc, setImageSrc] = useState<string | null>(null);
  const [loadedImg, setLoadedImg] = useState<HTMLImageElement | null>(null);
  const [imgSize, setImgSize] = useState<{ w: number; h: number }>({ w: 0, h: 0 });
  const [boxes, setBoxes] = useState<NormalizedCropBox[]>(() => [makeDefaultBox(0)]);
  const [activeBoxId, setActiveBoxId] = useState<string>("");
  const [polarity, setPolarity] = useState<PolarityMode>("auto");
  const [threshold, setThreshold] = useState<number | null>(null);
  const [rotationDeg, setRotationDeg] = useState<number>(0);
  const [showAdjustments, setShowAdjustments] = useState<boolean>(false);
  const [scope, setScope] = useState<FontImageMatchScope>("all");
  const [resultsViewMode, setResultsViewMode] = useState<"grid" | "list">("grid");
  const autoDetectedSrcRef = useRef<string | null>(null);

  const [dragState, setDragState] = useState<DragInteraction>({ kind: "none" });
  const [matching, setMatching] = useState(false);
  const [matchProgress, setMatchProgress] = useState<ImageMatchProgressEvent | null>(null);
  const [liveResults, setLiveResults] = useState<FontImageMatchCandidate[]>([]);
  const [matchElapsedMs, setMatchElapsedMs] = useState<number>(0);
  const matchAbortRef = useRef<AbortController | null>(null);
  const matchSeqRef = useRef<number>(0);
  const [deepVerifyingIds, setDeepVerifyingIds] = useState<Set<string>>(new Set());
  const [downloadingId, setDownloadingId] = useState<string | null>(null);
  const [report, setReport] = useState<FontImageMatchReport | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [selectedFontId, setSelectedFontId] = useState<string | null>(null);

  // Overlay Diff state
  const [overlayMode, setOverlayMode] = useState<"overlay" | "side_by_side">("overlay");
  const [overlayStyle, setOverlayStyle] = useState<"outline" | "fill">("outline");
  const [overlayBackdrop, setOverlayBackdrop] = useState<"raw" | "binary">("raw");
  const [overlayOpacity, setOverlayOpacity] = useState<number>(1);
  const [overlayScale, setOverlayScale] = useState<number>(1.0);
  const [overlayOffset, setOverlayOffset] = useState<{ x: number; y: number }>({ x: 0, y: 0 });
  const [overlayColor, setOverlayColor] = useState<"#ef4444" | "#06b6d4">("#ef4444");
  const [overlayBoxIdx, setOverlayBoxIdx] = useState<number>(0);
  const overlayDragRef = useRef<{ startX: number; startY: number; origX: number; origY: number } | null>(
    null
  );

  const [loadedFaces, setLoadedFaces] = useState<Record<string, FontFaceLoadResult>>({});

  // Screenshot OCR state (native OS engine by default, silent & non-blocking)
  const [ocrBusy, setOcrBusy] = useState(false);
  const [ocrAiBusy, setOcrAiBusy] = useState(false);
  const [ocrResult, setOcrResult] = useState<EnhancedOcrResult | null>(null);
  const [ocrText, setOcrText] = useState("");
  const [ocrCycle, setOcrCycle] = useState(0);
  const [ocrCopied, setOcrCopied] = useState(false);
  const [visualAllBoxes, setVisualAllBoxes] = useState<DetectedBoxRect[]>([]);
  const [hoveredOcrChar, setHoveredOcrChar] = useState<OcrCharBox | null>(null);
  const ocrSeqRef = useRef<number>(0);
  const ocrAbortRef = useRef<AbortController | null>(null);
  const userEditedCharsRef = useRef<boolean>(false);
  const pointerDownClientRef = useRef<{ x: number; y: number } | null>(null);

  // Responsive viewport tracking (synchronized with Tailwind sm=640px / lg=1024px)
  const [viewportWidth, setViewportWidth] = useState<number>(() =>
    typeof window !== "undefined" ? window.innerWidth : 1280
  );
  const [compactTab, setCompactTab] = useState<"crop" | "results">("crop");
  const [narrowOverlayExpanded, setNarrowOverlayExpanded] = useState<boolean>(true);
  const [stageContainerEl, setStageContainerEl] = useState<HTMLDivElement | null>(null);
  const [stageBoxSize, setStageBoxSize] = useState<{ w: number; h: number }>({ w: 0, h: 0 });

  const isCompactLayout = viewportWidth < 1024;
  const isNarrowLayout = viewportWidth < 640;

  useEffect(() => {
    if (typeof window === "undefined") return;
    const onResize = () => setViewportWidth(window.innerWidth);
    onResize();
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);

  useEffect(() => {
    if (!stageContainerEl) {
      setStageBoxSize({ w: 0, h: 0 });
      return;
    }
    const sync = () => {
      const w = stageContainerEl.clientWidth;
      const h = stageContainerEl.clientHeight;
      setStageBoxSize((prev) => (prev.w === w && prev.h === h ? prev : { w, h }));
    };
    sync();
    if (typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(sync);
    ro.observe(stageContainerEl);
    return () => ro.disconnect();
  }, [stageContainerEl]);

  const stageImgStyle = useMemo<React.CSSProperties | undefined>(() => {
    if (imgSize.w <= 0 || imgSize.h <= 0) return undefined;
    if (stageBoxSize.w > 48 && (!isCompactLayout || stageBoxSize.h > 48)) {
      // Reserve horizontal padding (px-4 => 32px) and top/bottom padding (pt-5 pb-3 => 32px)
      // so active crop box top labels (bottom-full mb-0.5) are never clipped.
      const availW = Math.max(80, stageBoxSize.w - 32);
      const availH = isCompactLayout ? Math.max(72, stageBoxSize.h - 32) : 196;
      const fitScale = Math.min(availW / imgSize.w, availH / imgSize.h);
      const scale = fitScale >= 1 ? Math.min(3, fitScale) : fitScale;
      return {
        width: `${Math.max(1, Math.round(imgSize.w * scale))}px`,
        height: `${Math.max(1, Math.round(imgSize.h * scale))}px`,
      };
    }
    if (imgSize.w < 440 && imgSize.h < 188) {
      const zoom = Math.min(3, 440 / imgSize.w, 188 / imgSize.h);
      if (zoom > 1.05) {
        return {
          width: `${Math.round(imgSize.w * zoom)}px`,
          height: `${Math.round(imgSize.h * zoom)}px`,
        };
      }
    }
    return undefined;
  }, [imgSize, stageBoxSize, isCompactLayout]);

  // Unified clickable glyph targets on the canvas (prefer WeChatOCR / Apple Vision / AI Vision
  // DP-aligned character boxes whenever available; fall back to visual boxes + OCR labels).
  const clickableGlyphs = useMemo<OcrCharBox[]>(() => {
    const ocrChars = ocrResult?.allChars || [];
    if (ocrResult && isNeuralOcrEngine(ocrResult.engineUsed) && ocrChars.length > 0) {
      return ocrChars;
    }
    if (visualAllBoxes.length === 0) {
      return ocrChars;
    }
    const fromVisual: OcrCharBox[] = visualAllBoxes.map((vb) => {
      const hit = findBestCharForBox(vb, ocrChars);
      return {
        x: vb.x,
        y: vb.y,
        w: vb.w,
        h: vb.h,
        ch: hit?.ch || "",
        confidence: hit?.confidence ?? 0,
      };
    });
    if (ocrChars.length >= Math.max(2, visualAllBoxes.length + 2)) {
      return ocrChars;
    }
    return fromVisual;
  }, [visualAllBoxes, ocrResult]);

  const loadNewImage = useCallback((src: string) => {
    autoDetectedSrcRef.current = null;
    ocrSeqRef.current += 1;
    ocrAbortRef.current?.abort();
    ocrAbortRef.current = null;
    matchSeqRef.current += 1;
    matchAbortRef.current?.abort();
    matchAbortRef.current = null;
    userEditedCharsRef.current = false;
    setMatching(false);
    setMatchProgress(null);
    setDeepVerifyingIds(new Set());
    setCompactTab("crop");
    setOcrBusy(false);
    setOcrAiBusy(false);
    setOcrResult(null);
    setOcrText("");
    setOcrCycle(0);
    setOcrCopied(false);
    setVisualAllBoxes([]);
    setHoveredOcrChar(null);
    setImageSrc(src);
    setReport(null);
    setLiveResults([]);
    setErrorMsg(null);
    setSelectedFontId(null);
    setThreshold(null);
    setRotationDeg(0);
    setPolarity("auto");
    const first = makeDefaultBox(0);
    setBoxes([first]);
    setActiveBoxId(first.id);
    composingBoxRef.current = {};
    setDraftChars({});
    setOverlayOffset({ x: 0, y: 0 });
    setOverlayScale(1.0);
    setOverlayBoxIdx(0);
  }, []);

  const runAutoDetectBoxes = useCallback(
    (
      img: HTMLImageElement,
      opts: {
        polarity: PolarityMode;
        threshold: number | null;
        rotationDeg?: number;
        preserveChars: boolean;
        notify: boolean;
      }
    ): DetectedBoxRect[] => {
      const allRects = detectCharacterBoxes(img, {
        polarity: opts.polarity,
        threshold: opts.threshold,
        rotationDeg: opts.rotationDeg ?? 0,
        maxBoxes: 24,
      });
      setVisualAllBoxes(allRects);
      const rects = detectCharacterBoxes(img, {
        polarity: opts.polarity,
        threshold: opts.threshold,
        rotationDeg: opts.rotationDeg ?? 0,
        maxBoxes: 3,
      });
      if (rects.length === 0) {
        if (opts.notify) {
          onNotify(t("imageMatch.autoDetectEmpty"));
        }
        return allRects;
      }
      const now = Date.now();
      let firstId = "";
      setBoxes((prev) => {
        const next: NormalizedCropBox[] = rects.map((r, idx) => ({
          id: `box-${now}-${idx}`,
          x: r.x,
          y: r.y,
          w: r.w,
          h: r.h,
          ch: opts.preserveChars ? prev[idx]?.ch ?? "" : "",
        }));
        firstId = next[0]?.id ?? "";
        return next;
      });
      composingBoxRef.current = {};
      setDraftChars({});
      setOverlayBoxIdx(0);
      window.setTimeout(() => {
        if (firstId) {
          setActiveBoxId(firstId);
          charInputRefs.current[firstId]?.focus();
        }
      }, 24);
      if (opts.notify) {
        onNotify(t("imageMatch.autoDetectedCount", { count: rects.length }));
      }
      return allRects;
    },
    [onNotify, t]
  );

  const applyOcrPickedBoxes = useCallback((picked: FusedAutoBox[]) => {
    if (picked.length === 0) return;
    const now = Date.now();
    const next: NormalizedCropBox[] = picked.map((c, idx) => ({
      id: `box-${now}-${idx}`,
      x: c.x,
      y: c.y,
      w: Math.max(MIN_BOX_SIZE, c.w),
      h: Math.max(MIN_BOX_SIZE, c.h),
      ch: c.ch,
    }));
    setBoxes(next);
    composingBoxRef.current = {};
    setDraftChars({});
    setOverlayBoxIdx(0);
    if (next[0]) {
      setActiveBoxId(next[0].id);
    }
  }, []);

  const runOcrRecognition = useCallback(
    async (
      img: HTMLImageElement,
      opts: {
        autoFill: boolean;
        manual: boolean;
        polarity: PolarityMode;
        threshold: number | null;
        rotationDeg: number;
        visualAll?: DetectedBoxRect[];
      }
    ) => {
      const seq = ++ocrSeqRef.current;
      ocrAbortRef.current?.abort();
      const controller = new AbortController();
      ocrAbortRef.current = controller;
      setOcrBusy(true);
      const visualBoxes =
        opts.visualAll ??
        detectCharacterBoxes(img, {
          polarity: opts.polarity,
          threshold: opts.threshold,
          rotationDeg: opts.rotationDeg,
          maxBoxes: 24,
        });
      setVisualAllBoxes(visualBoxes);
      try {
        const res = await recognizeImageSmart(img, {
          polarity: opts.polarity,
          threshold: opts.threshold,
          rotationDeg: opts.rotationDeg,
          langHint: ocrConfig?.preferredLang,
          visualBoxes,
          signal: controller.signal,
        });
        if (seq !== ocrSeqRef.current) return;
        setOcrResult(res);
        setOcrText(res.fullText);
        setOcrCycle(0);

        const canOverwriteBoxes = opts.manual || !userEditedCharsRef.current;
        if (opts.autoFill && canOverwriteBoxes) {
          const fused = buildFusedAutoBoxes(visualBoxes, res, 3, 0);
          const filledCount = fused.filter((b) => b.ch.trim().length > 0).length;
          if (fused.length > 0) {
            applyOcrPickedBoxes(fused);
            if (opts.manual) {
              if (filledCount > 0) {
                onNotify(t("imageMatch.ocrRecognizedSummary", { count: filledCount }));
              } else {
                onNotify(t("imageMatch.autoDetectedCount", { count: fused.length }));
              }
            }
          } else if (res.fullText.trim()) {
            // Plain-text fallback (e.g. HTTP OCR without boxes): map chars onto existing boxes in order.
            const flatChars = Array.from(res.fullText.replace(/\s+/g, ""));
            setBoxes((prev) =>
              prev.map((b, idx) => ({
                ...b,
                ch: b.ch.trim() && !opts.manual ? b.ch : flatChars[idx] ?? b.ch,
              }))
            );
            if (opts.manual) {
              onNotify(
                t("imageMatch.ocrRecognizedSummary", {
                  count: Math.min(3, flatChars.length),
                })
              );
            }
          } else if (opts.manual) {
            if (visualBoxes.length > 0) {
              runAutoDetectBoxes(img, {
                polarity: opts.polarity,
                threshold: opts.threshold,
                rotationDeg: opts.rotationDeg,
                preserveChars: false,
                notify: true,
              });
            } else {
              onNotify(t("imageMatch.ocrEmpty"));
            }
          }
        }
      } catch (err) {
        if (seq !== ocrSeqRef.current) return;
        if (err instanceof DOMException && err.name === "AbortError") return;
        if (opts.manual) {
          if (visualBoxes.length > 0) {
            runAutoDetectBoxes(img, {
              polarity: opts.polarity,
              threshold: opts.threshold,
              rotationDeg: opts.rotationDeg,
              preserveChars: false,
              notify: true,
            });
          } else {
            onNotify(err instanceof Error ? err.message : String(err));
          }
        }
      } finally {
        if (seq === ocrSeqRef.current) {
          setOcrBusy(false);
          if (ocrAbortRef.current === controller) {
            ocrAbortRef.current = null;
          }
        }
      }
    },
    [ocrConfig?.preferredLang, applyOcrPickedBoxes, runAutoDetectBoxes, onNotify, t]
  );

  const handleRunAiOcr = useCallback(async () => {
    if (!loadedImg || !aiConfig || !aiReady) return;
    const seq = ++ocrSeqRef.current;
    ocrAbortRef.current?.abort();
    ocrAbortRef.current = null;
    setOcrAiBusy(true);
    try {
      const visualBoxes =
        visualAllBoxes.length > 0
          ? visualAllBoxes
          : detectCharacterBoxes(loadedImg, {
              polarity,
              threshold,
              rotationDeg,
              maxBoxes: 24,
            });
      setVisualAllBoxes(visualBoxes);
      const res = await recognizeImageWithAiFallback(loadedImg, aiConfig, ocrConfig, {
        polarity,
        threshold,
        rotationDeg,
        visualBoxes,
      });
      if (seq !== ocrSeqRef.current) return;
      setOcrResult(res);
      setOcrText(res.fullText);
      setOcrCycle(0);
      const fused = buildFusedAutoBoxes(visualBoxes, res, 3, 0);
      if (fused.length > 0) {
        applyOcrPickedBoxes(fused);
        onNotify(
          t("imageMatch.ocrRecognizedSummary", {
            count: fused.filter((b) => b.ch.trim().length > 0).length || fused.length,
          })
        );
      } else if (res.fullText.trim()) {
        const flatChars = Array.from(res.fullText.replace(/\s+/g, ""));
        setBoxes((prev) =>
          prev.map((b, idx) => ({
            ...b,
            ch: flatChars[idx] ?? b.ch,
          }))
        );
        onNotify(
          t("imageMatch.ocrRecognizedSummary", { count: Math.min(3, flatChars.length) })
        );
      } else {
        onNotify(t("imageMatch.ocrEmpty"));
      }
    } catch (err) {
      if (seq !== ocrSeqRef.current) return;
      onNotify(err instanceof Error ? err.message : String(err));
    } finally {
      if (seq === ocrSeqRef.current) {
        setOcrAiBusy(false);
      }
    }
  }, [loadedImg, aiConfig, aiReady, ocrConfig, visualAllBoxes, polarity, threshold, rotationDeg, applyOcrPickedBoxes, onNotify, t]);

  const handleApplyManualTextSplit = useCallback(() => {
    if (!loadedImg) return;
    const clean = ocrText.replace(/\s+/g, "");
    if (!clean) return;
    const visualBoxes =
      visualAllBoxes.length > 0
        ? visualAllBoxes
        : detectCharacterBoxes(loadedImg, {
            polarity,
            threshold,
            rotationDeg,
            maxBoxes: 24,
          });
    setVisualAllBoxes(visualBoxes);
    const primaryOcrLineBox =
      ocrResult && ocrResult.lines.length === 1 && ocrResult.lines[0].box.w > 0.01 && ocrResult.lines[0].box.h > 0.01
        ? ocrResult.lines[0].box
        : null;
    const split = applyManualLineTextToBoxes(loadedImg, ocrText, visualBoxes, {
      polarity,
      threshold,
      maxBoxes: 3,
      ocrLineBox: primaryOcrLineBox,
    });
    if (split.length > 0) {
      applyOcrPickedBoxes(split);
      onNotify(t("imageMatch.ocrRecognizedSummary", { count: split.length }));
    }
  }, [
    loadedImg,
    ocrText,
    ocrResult,
    visualAllBoxes,
    polarity,
    threshold,
    rotationDeg,
    applyOcrPickedBoxes,
    onNotify,
    t,
  ]);

  const handleCycleOcrChars = useCallback(() => {
    const nextCycle = ocrCycle + 1;
    const picked = ocrResult
      ? buildFusedAutoBoxes(visualAllBoxes, ocrResult, 3, nextCycle)
      : visualAllBoxes.length > 0
        ? buildFusedAutoBoxes(
            visualAllBoxes,
            {
              engineUsed: "visual",
              fullText: "",
              lines: [],
              allChars: [],
              durationMs: 0,
              avgConfidence: 0,
              warnings: [],
            },
            3,
            nextCycle
          )
        : [];
    if (picked.length > 0) {
      setOcrCycle(nextCycle);
      applyOcrPickedBoxes(picked);
    }
  }, [ocrResult, visualAllBoxes, ocrCycle, applyOcrPickedBoxes]);

  const handleCopyOcrText = useCallback(async () => {
    const clean = ocrText.trim();
    if (!clean) return;
    try {
      await navigator.clipboard.writeText(clean);
      setOcrCopied(true);
      onNotify(t("imageMatch.ocrCopied"));
      window.setTimeout(() => setOcrCopied(false), 1600);
    } catch {
      // Fallback ignored
    }
  }, [ocrText, onNotify, t]);

  const handleUseOcrAsPreview = useCallback(() => {
    const firstLine = ocrText
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean)
      .join(" ")
      .slice(0, 60);
    if (!firstLine || !onSetPreviewText) return;
    onSetPreviewText(firstLine);
    onNotify(t("imageMatch.ocrSetPreviewDone"));
  }, [ocrText, onSetPreviewText, onNotify, t]);

  // Automatically detect character boxes (instant) and run silent native OCR when a new image finishes loading.
  useEffect(() => {
    if (!loadedImg || !imageSrc) return;
    if (autoDetectedSrcRef.current === imageSrc) return;
    autoDetectedSrcRef.current = imageSrc;
    const visualAll = runAutoDetectBoxes(loadedImg, {
      polarity: "auto",
      threshold: null,
      rotationDeg: 0,
      preserveChars: false,
      notify: false,
    });
    if (ocrConfig?.autoRecognize !== false) {
      void runOcrRecognition(loadedImg, {
        autoFill: true,
        manual: false,
        polarity: "auto",
        threshold: null,
        rotationDeg: 0,
        visualAll,
      });
    }
  }, [loadedImg, imageSrc, runAutoDetectBoxes, runOcrRecognition, ocrConfig?.autoRecognize]);

  // Subscribe to real-time backend matching progress + live top-K ranking updates while dialog is open.
  useEffect(() => {
    if (!open) return;
    let active = true;
    let unlisten: (() => void) | null = null;
    void listenEvent<ImageMatchProgressEvent>("image-match-progress", (ev) => {
      if (!active) return;
      setMatchProgress(ev);
      if (ev.partialResults && ev.partialResults.length > 0) {
        setLiveResults(ev.partialResults);
        // Always auto-follow the current highest-matching candidate (#1) while ranking updates.
        setSelectedFontId(null);
      }
    }).then((fn) => {
      if (active) unlisten = fn;
      else fn();
    });
    return () => {
      active = false;
      unlisten?.();
    };
  }, [open]);

  // Smooth elapsed-time ticker while matching so the UI visibly responds immediately.
  useEffect(() => {
    if (!matching) return;
    const started = performance.now();
    setMatchElapsedMs(0);
    const id = window.setInterval(() => {
      setMatchElapsedMs(Math.round(performance.now() - started));
    }, 100);
    return () => window.clearInterval(id);
  }, [matching]);

  // Abort any in-flight match or OCR when closing the dialog.
  useEffect(() => {
    if (!open) {
      if (matchAbortRef.current) {
        matchAbortRef.current.abort();
        matchAbortRef.current = null;
      }
      if (ocrAbortRef.current) {
        ocrAbortRef.current.abort();
        ocrAbortRef.current = null;
      }
    }
  }, [open]);

  const handleCancelMatch = useCallback(() => {
    matchSeqRef.current += 1;
    matchAbortRef.current?.abort();
    matchAbortRef.current = null;
    setMatching(false);
    setMatchProgress(null);
    setDeepVerifyingIds(new Set());
  }, []);

  // Consume initial image pasted or dropped from main window.
  useEffect(() => {
    if (!open || !initialImageSrc) return;
    loadNewImage(initialImageSrc);
    onConsumeInitialImage?.();
  }, [open, initialImageSrc, loadNewImage, onConsumeInitialImage]);

  // Load HTMLImageElement whenever imageSrc updates.
  useEffect(() => {
    if (!imageSrc) {
      setLoadedImg(null);
      setImgSize({ w: 0, h: 0 });
      return;
    }
    let cancelled = false;
    const img = new Image();
    img.onload = () => {
      if (cancelled) return;
      setLoadedImg(img);
      setImgSize({ w: img.naturalWidth || img.width, h: img.naturalHeight || img.height });
    };
    img.onerror = () => {
      if (cancelled) return;
      setLoadedImg(null);
      setErrorMsg(t("imageMatch.loadFailed"));
    };
    img.src = imageSrc;
    return () => {
      cancelled = true;
    };
  }, [imageSrc, t]);

  // Listen for Ctrl+V image paste while dialog is open.
  useEffect(() => {
    if (!open) return;
    const onPaste = async (e: ClipboardEvent) => {
      const items = Array.from(e.clipboardData?.items || []);
      const imgItem = items.find((it) => it.type.startsWith("image/"));
      const fileFallback = Array.from(e.clipboardData?.files || []).find(
        (f) => f.type.startsWith("image/") || /\.(png|jpe?g|webp|bmp|gif)$/i.test(f.name)
      );
      const blob = imgItem?.getAsFile() || fileFallback;
      if (!blob) return;
      e.preventDefault();
      try {
        const url = await fileToDataUrl(blob);
        loadNewImage(url);
      } catch (err) {
        onNotify(String(err));
      }
    };
    window.addEventListener("paste", onPaste);
    return () => window.removeEventListener("paste", onPaste);
  }, [open, loadNewImage, onNotify]);

  // Preprocess all boxes reactively.
  const preprocessedMap = useMemo(() => {
    const out: Record<string, PreprocessedGlyphResult | null> = {};
    if (!loadedImg) return out;
    for (const box of boxes) {
      out[box.id] = preprocessCropToGlyph(loadedImg, box, {
        threshold,
        polarity,
        rotationDeg,
      });
    }
    return out;
  }, [loadedImg, boxes, threshold, polarity, rotationDeg]);

  const activeBox = useMemo(
    () => boxes.find((b) => b.id === activeBoxId) || boxes[0] || null,
    [boxes, activeBoxId]
  );

  const activePreprocessed = activeBox ? preprocessedMap[activeBox.id] || null : null;

  const readySamples = useMemo(() => {
    const list: PreprocessedGlyphResult[] = [];
    for (const box of boxes) {
      const ch = Array.from(box.ch.trim())[0] || "";
      const prep = preprocessedMap[box.id];
      if (ch && prep && prep.sample.pixels.length > 0) {
        list.push({
          ...prep,
          sample: { ...prep.sample, ch },
        });
      }
    }
    return list;
  }, [boxes, preprocessedMap]);

  const runMatch = useCallback(
    async (opts?: { deepIds?: string[]; maxLocal?: number }) => {
      if (readySamples.length === 0) {
        setErrorMsg(t("imageMatch.needCharAndCrop"));
        return;
      }
      const seq = ++matchSeqRef.current;
      matchAbortRef.current?.abort();
      const controller = new AbortController();
      matchAbortRef.current = controller;

      setMatching(true);
      setMatchProgress(null);
      setLiveResults([]);
      setSelectedFontId(null);
      setCompactTab("results");
      if (!opts?.deepIds || opts.deepIds.length === 0) {
        setReport(null);
      }
      setErrorMsg(null);
      try {
        const res = await matchFontsByGlyphs(
          {
            samples: readySamples.map((r) => r.sample),
            scope,
            limit: 40,
            maxLocalCandidates: opts?.maxLocal ?? 2000,
            maxCloudPreviewFetches: 12,
            deepCloudFontIds: opts?.deepIds,
          },
          controller.signal
        );
        if (seq !== matchSeqRef.current) return;
        setReport(res);
        setLiveResults([]);
        if (opts?.deepIds && opts.deepIds.length > 0) {
          await onLibraryChanged();
        }
        // Always auto-switch bottom-left preview to the final highest-matching font (#1).
        setSelectedFontId(null);
        setOverlayOffset({ x: 0, y: 0 });
        setOverlayScale(1.0);
      } catch (err) {
        if (seq !== matchSeqRef.current) return;
        if (err instanceof DOMException && err.name === "AbortError") return;
        setErrorMsg(err instanceof Error ? err.message : String(err));
      } finally {
        if (seq === matchSeqRef.current) {
          setMatching(false);
          setMatchProgress(null);
          setDeepVerifyingIds(new Set());
          if (matchAbortRef.current === controller) {
            matchAbortRef.current = null;
          }
        }
      }
    },
    [readySamples, scope, t, onLibraryChanged]
  );

  // Deduplicate identical fonts across multiple local folders (prefers installed / higher score).
  // Streams `liveResults` progressively while matching so users can watch candidates sort in real time.
  const displayResults = useMemo(() => {
    const sourceList = report ? report.results : liveResults;
    if (sourceList.length === 0) return [] as FontImageMatchCandidate[];
    const seenSha = new Set<string>();
    const seenPs = new Set<string>();
    const out: FontImageMatchCandidate[] = [];
    for (const cand of sourceList) {
      const f = cand.font;
      const sha = (f.fileSha256 || "").trim().toLowerCase();
      if (sha && seenSha.has(sha)) continue;
      const ps = (f.postscriptName || "").trim().toLowerCase();
      const psKey =
        ps && !ps.includes("?")
          ? `${ps}|${(f.subfamily || "").trim().toLowerCase()}`
          : "";
      if (psKey && seenPs.has(psKey)) continue;
      if (sha) seenSha.add(sha);
      if (psKey) seenPs.add(psKey);
      out.push(cand);
    }
    return out;
  }, [report, liveResults]);

  // Load FontFace previews after matching completes (skipping candidates already rendered as vector SVGs in grid mode).
  useEffect(() => {
    if (!open || matching || displayResults.length === 0) return;
    let active = true;
    const handles: FontFaceAcquireHandle[] = [];
    const sampleText =
      readySamples.map((s) => s.sample.ch).join("") + " 山川湖海 Design 0123";

    displayResults.slice(0, 24).forEach((cand) => {
      if (resultsViewMode === "grid" && cand.overlaySvgs && cand.overlaySvgs.length > 0) {
        return;
      }
      const f = cand.font;
      const isCloud =
        f.sourceType === "cloud" ||
        f.sourceType === "public" ||
        f.filePath.startsWith("cloud://");
      // Never eagerly download full remote cloud fonts just for list preview if preview subset isn't usable.
      if (isCloud && !f.isInstalled && !f.isActivated && !canUsePreviewSubset(f, sampleText)) {
        if (cand.sourceScope !== "cloud_cached" && !canUsePreviewSubset(f, "AgR8&")) {
          return;
        }
      }
      const mode = canUsePreviewSubset(f, sampleText) ? "preview" : "full";
      const h = acquireFontFace(f, apiBaseUrl, { mode, dwellMs: 0 });
      handles.push(h);
      h.promise
        .then((res) => {
          if (active) {
            setLoadedFaces((prev) =>
              prev[f.id]?.cssFamily === res.cssFamily && prev[f.id]?.status === res.status
                ? prev
                : { ...prev, [f.id]: res }
            );
          }
        })
        .catch(() => {});
    });

    return () => {
      active = false;
      handles.forEach((h) => h.cancel());
    };
  }, [open, matching, resultsViewMode, displayResults, apiBaseUrl, readySamples]);

  const handleStagePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!stageRef.current || !loadedImg) return;
    const rect = stageRef.current.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;
    const nx = clamp01((e.clientX - rect.left) / rect.width);
    const ny = clamp01((e.clientY - rect.top) / rect.height);
    pointerDownClientRef.current = { x: e.clientX, y: e.clientY };
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);

    // Check resize handles on active box first
    if (activeBox) {
      const handleRadiusX = 12 / rect.width;
      const handleRadiusY = 12 / rect.height;
      const corners: Array<{ key: "nw" | "ne" | "sw" | "se"; cx: number; cy: number }> = [
        { key: "nw", cx: activeBox.x, cy: activeBox.y },
        { key: "ne", cx: activeBox.x + activeBox.w, cy: activeBox.y },
        { key: "sw", cx: activeBox.x, cy: activeBox.y + activeBox.h },
        { key: "se", cx: activeBox.x + activeBox.w, cy: activeBox.y + activeBox.h },
      ];
      for (const c of corners) {
        if (Math.abs(nx - c.cx) <= handleRadiusX && Math.abs(ny - c.cy) <= handleRadiusY) {
          setDragState({
            kind: "resize",
            boxId: activeBox.id,
            corner: c.key,
            startX: nx,
            startY: ny,
            orig: { ...activeBox },
          });
          return;
        }
      }
    }

    // Check if clicking inside any existing box
    for (let i = boxes.length - 1; i >= 0; i--) {
      const b = boxes[i];
      if (nx >= b.x && nx <= b.x + b.w && ny >= b.y && ny <= b.y + b.h) {
        setActiveBoxId(b.id);
        setDragState({
          kind: "move",
          boxId: b.id,
          startX: nx,
          startY: ny,
          orig: { ...b },
        });
        return;
      }
    }

    // Otherwise start drawing a new region for the active box
    const targetId = activeBox?.id || boxes[0]?.id;
    if (!targetId) return;
    setDragState({ kind: "draw", boxId: targetId, anchorX: nx, anchorY: ny });
    setBoxes((prev) =>
      prev.map((b) =>
        b.id === targetId ? { ...b, x: nx, y: ny, w: 0.01, h: 0.01 } : b
      )
    );
  };

  const handleStagePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!stageRef.current) return;
    const rect = stageRef.current.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;
    const nx = clamp01((e.clientX - rect.left) / rect.width);
    const ny = clamp01((e.clientY - rect.top) / rect.height);

    if (dragState.kind === "none") {
      if (clickableGlyphs.length > 0) {
        const hit = findClosestGlyphAtPoint(clickableGlyphs, nx, ny);
        setHoveredOcrChar((prev) =>
          prev?.ch === hit?.ch && prev?.x === hit?.x && prev?.y === hit?.y ? prev : hit
        );
      }
      return;
    }

    if (dragState.kind === "move") {
      const dx = nx - dragState.startX;
      const dy = ny - dragState.startY;
      const nextX = Math.max(0, Math.min(1 - dragState.orig.w, dragState.orig.x + dx));
      const nextY = Math.max(0, Math.min(1 - dragState.orig.h, dragState.orig.y + dy));
      setBoxes((prev) =>
        prev.map((b) => (b.id === dragState.boxId ? { ...b, x: nextX, y: nextY } : b))
      );
      return;
    }

    if (dragState.kind === "resize") {
      const o = dragState.orig;
      let left = o.x;
      let top = o.y;
      let right = o.x + o.w;
      let bottom = o.y + o.h;
      if (dragState.corner.includes("w")) left = Math.min(right - MIN_BOX_SIZE, nx);
      if (dragState.corner.includes("e")) right = Math.max(left + MIN_BOX_SIZE, nx);
      if (dragState.corner.includes("n")) top = Math.min(bottom - MIN_BOX_SIZE, ny);
      if (dragState.corner.includes("s")) bottom = Math.max(top + MIN_BOX_SIZE, ny);
      setBoxes((prev) =>
        prev.map((b) =>
          b.id === dragState.boxId
            ? { ...b, x: left, y: top, w: right - left, h: bottom - top }
            : b
        )
      );
      return;
    }

    if (dragState.kind === "draw") {
      const left = Math.min(dragState.anchorX, nx);
      const top = Math.min(dragState.anchorY, ny);
      const w = Math.max(0.01, Math.abs(nx - dragState.anchorX));
      const h = Math.max(0.01, Math.abs(ny - dragState.anchorY));
      setBoxes((prev) =>
        prev.map((b) => (b.id === dragState.boxId ? { ...b, x: left, y: top, w, h } : b))
      );
    }
  };

  const handleStagePointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    if (dragState.kind === "none") return;
    try {
      (e.currentTarget as HTMLElement).releasePointerCapture(e.pointerId);
    } catch {
      // ignore
    }
    const downPt = pointerDownClientRef.current;
    pointerDownClientRef.current = null;
    const moveDist = downPt
      ? Math.hypot(e.clientX - downPt.x, e.clientY - downPt.y)
      : 999;

    if (dragState.kind === "draw") {
      const boxId = dragState.boxId;
      // Single click on any detected glyph snaps the active box directly onto it!
      let snappedOcrHit: OcrCharBox | null = null;
      if (moveDist < 5 && stageRef.current && clickableGlyphs.length > 0) {
        const rect = stageRef.current.getBoundingClientRect();
        if (rect.width > 0 && rect.height > 0) {
          const nx = clamp01((e.clientX - rect.left) / rect.width);
          const ny = clamp01((e.clientY - rect.top) / rect.height);
          snappedOcrHit = findClosestGlyphAtPoint(clickableGlyphs, nx, ny);
        }
      }

      setBoxes((prev) =>
        prev.map((b) => {
          if (b.id !== boxId) return b;
          if (snappedOcrHit) {
            return {
              ...b,
              x: snappedOcrHit.x,
              y: snappedOcrHit.y,
              w: Math.max(MIN_BOX_SIZE, snappedOcrHit.w),
              h: Math.max(MIN_BOX_SIZE, snappedOcrHit.h),
              ch: snappedOcrHit.ch,
            };
          }
          const finalBox =
            b.w < MIN_BOX_SIZE || b.h < MIN_BOX_SIZE
              ? {
                  ...b,
                  w: Math.max(0.14, b.w),
                  h: Math.max(0.2, b.h),
                  x: Math.min(0.86, b.x),
                  y: Math.min(0.8, b.y),
                }
              : b;
          const cached = ocrResult ? findBestCharForBox(finalBox, ocrResult.allChars) : null;
          return cached ? { ...finalBox, ch: cached.ch } : finalBox;
        })
      );
      if (!snappedOcrHit) {
        const inputEl = charInputRefs.current[boxId];
        if (inputEl) {
          inputEl.focus();
          inputEl.select();
        }
      }
    } else if (
      (dragState.kind === "move" || dragState.kind === "resize") &&
      moveDist >= 4 &&
      ocrResult &&
      ocrResult.allChars.length > 0
    ) {
      // 0ms cached OCR char auto-fill when user drags or resizes a box onto another character.
      const boxId = dragState.boxId;
      setBoxes((prev) =>
        prev.map((b) => {
          if (b.id !== boxId) return b;
          const cached = findBestCharForBox(b, ocrResult.allChars);
          return cached ? { ...b, ch: cached.ch } : b;
        })
      );
    }
    setDragState({ kind: "none" });
  };

  const handleAddBox = () => {
    if (boxes.length >= 3) return;
    const next = makeDefaultBox(boxes.length);
    setBoxes((prev) => [...prev, next]);
    setActiveBoxId(next.id);
    window.setTimeout(() => {
      charInputRefs.current[next.id]?.focus();
    }, 20);
  };

  const handleRemoveBox = (id: string) => {
    if (boxes.length <= 1) return;
    setBoxes((prev) => {
      const filtered = prev.filter((b) => b.id !== id);
      if (activeBoxId === id && filtered[0]) {
        setActiveBoxId(filtered[0].id);
      }
      return filtered;
    });
  };

  const handleFilePicked = async (file: File | null | undefined) => {
    if (!file) return;
    if (!file.type.startsWith("image/") && !/\.(png|jpe?g|webp|bmp|gif)$/i.test(file.name)) {
      onNotify(t("imageMatch.unsupportedFile"));
      return;
    }
    try {
      const url = await fileToDataUrl(file);
      loadNewImage(url);
    } catch (err) {
      onNotify(String(err));
    }
  };

  const handleDeepVerifyTopCloud = async () => {
    if (!report) return;
    const targets = displayResults
      .filter((r) => r.matchKind === "feature_estimate" && r.canDeepVerify)
      .slice(0, 5)
      .map((r) => r.font.id);
    if (targets.length === 0) return;
    setDeepVerifyingIds(new Set(targets));
    await runMatch({ deepIds: targets });
  };

  const handleDeepVerifySingle = async (fontId: string) => {
    setDeepVerifyingIds(new Set([fontId]));
    await runMatch({ deepIds: [fontId] });
  };

  const handleDownloadCloud = async (cand: FontImageMatchCandidate) => {
    const f = cand.font;
    if (isPublicDownloadBlocked(f)) {
      const url = f.licenseRef?.getUrl;
      if (url) openExternalUrl(url).catch(() => {});
      return;
    }
    setDownloadingId(f.id);
    try {
      await onDownloadCloudFont(f);
      // Re-run match so this freshly cached font receives exact pixel score & overlay SVG!
      await runMatch();
    } catch (err) {
      onNotify(String(err));
    } finally {
      setDownloadingId(null);
    }
  };

  const selectedCandidate = useMemo(() => {
    if (displayResults.length === 0) return null;
    if (selectedFontId) {
      const found = displayResults.find((r) => r.font.id === selectedFontId);
      if (found) return found;
    }
    return displayResults[0];
  }, [displayResults, selectedFontId]);

  const selectedCandidateIndex = useMemo(() => {
    if (!selectedCandidate) return -1;
    return displayResults.findIndex((r) => r.font.id === selectedCandidate.font.id);
  }, [displayResults, selectedCandidate]);

  // Reset manual overlay pan/zoom whenever the previewed candidate switches.
  useEffect(() => {
    setOverlayOffset({ x: 0, y: 0 });
    setOverlayScale(1.0);
  }, [selectedCandidate?.font.id]);

  const deepVerifiableCloudCount = useMemo(() => {
    return displayResults.filter(
      (r) => r.matchKind === "feature_estimate" && r.canDeepVerify
    ).length;
  }, [displayResults]);

  const activeOverlaySample = readySamples[overlayBoxIdx] || readySamples[0] || null;
  const activeOverlaySvg = useMemo(() => {
    if (!selectedCandidate || !activeOverlaySample) return null;
    return (
      selectedCandidate.overlaySvgs.find(
        (s) => s.ch === activeOverlaySample.sample.ch
      ) ||
      selectedCandidate.overlaySvgs[overlayBoxIdx] ||
      selectedCandidate.overlaySvgs[0] ||
      null
    );
  }, [selectedCandidate, activeOverlaySample, overlayBoxIdx]);

  // Exact 87.5% active box (56 / 64 = 224 / 256) inside the overlay preview canvas.
  const overlayCanvasPx = isCompactLayout && isNarrowLayout ? 112 : 196;
  const overlaySvgSize = useMemo(() => {
    const maxPx = overlayCanvasPx * 0.875;
    if (!activeOverlaySvg) return { w: maxPx, h: maxPx };
    const aspect = activeOverlaySvg.viewWidth / Math.max(1, activeOverlaySvg.viewHeight);
    if (aspect >= 1) {
      return { w: maxPx, h: maxPx / aspect };
    }
    return { w: maxPx * aspect, h: maxPx };
  }, [activeOverlaySvg, overlayCanvasPx]);

  const sourceBadgeLabel = (src: string): string => {
    switch (src) {
      case "installed":
        return t("imageMatch.srcInstalled");
      case "local":
        return t("imageMatch.srcLocal");
      case "cloud_cached":
        return t("imageMatch.srcCloudCached");
      case "cloud_preview":
        return t("imageMatch.srcCloudPreview");
      default:
        return t("imageMatch.srcCloudMeta");
    }
  };

  const hasMatchActivity = matching || displayResults.length > 0 || Boolean(report);
  const showCompactTabs =
    isCompactLayout && Boolean(imageSrc) && (hasMatchActivity || compactTab === "results");

  const scopeOptions = [
    { id: "all" as const, label: t("imageMatch.scopeAll"), shortLabel: t("imageMatch.scopeAllShort") },
    { id: "local" as const, label: t("imageMatch.scopeLocal"), shortLabel: t("imageMatch.scopeLocal") },
    { id: "cloud" as const, label: t("imageMatch.scopeCloud"), shortLabel: t("imageMatch.scopeCloud") },
    {
      id: "free_commercial" as const,
      label: t("imageMatch.scopeFree"),
      shortLabel: t("imageMatch.scopeFree"),
    },
  ];

  const renderCompactTabPills = (fullWidth = false) => (
    <div
      className={cn(
        "items-center rounded-md bg-muted/60 p-0.5 shrink-0",
        fullWidth ? "grid grid-cols-2 w-full" : "inline-flex"
      )}
    >
      <button
        type="button"
        onClick={() => setCompactTab("crop")}
        className={cn(
          "inline-flex items-center justify-center gap-1 rounded px-2.5 py-0.5 text-[11.5px] transition-colors",
          compactTab === "crop"
            ? "bg-card text-foreground font-medium shadow-sm"
            : "text-muted-foreground hover:text-foreground"
        )}
      >
        <Crop className="w-3 h-3 shrink-0" />
        <span>{t("imageMatch.tabCrop")}</span>
      </button>
      <button
        type="button"
        onClick={() => setCompactTab("results")}
        className={cn(
          "inline-flex items-center justify-center gap-1 rounded px-2.5 py-0.5 text-[11.5px] transition-colors",
          compactTab === "results"
            ? "bg-card text-foreground font-medium shadow-sm"
            : "text-muted-foreground hover:text-foreground"
        )}
      >
        {matching ? (
          <span className="w-1.5 h-1.5 rounded-full bg-primary animate-pulse shrink-0" />
        ) : (
          <Layers className="w-3 h-3 shrink-0" />
        )}
        <span>{t("imageMatch.tabResults")}</span>
        {displayResults.length > 0 && (
          <span className="font-mono text-[10px] tabular-nums opacity-75">
            {displayResults.length}
          </span>
        )}
      </button>
    </div>
  );

  const renderEmptyDropZone = () => (
    <div className="flex-1 flex p-4 min-h-0">
      <div
        onDragOver={(e) => {
          e.preventDefault();
          e.stopPropagation();
        }}
        onDrop={(e) => {
          e.preventDefault();
          e.stopPropagation();
          void handleFilePicked(e.dataTransfer.files?.[0]);
        }}
        onClick={() => fileInputRef.current?.click()}
        className="flex-1 min-h-[200px] rounded-xl border border-dashed border-border hover:border-foreground/40 bg-card/30 flex flex-col items-center justify-center gap-2.5 p-6 text-center cursor-pointer transition-colors"
      >
        <ImagePlus className="w-7 h-7 text-muted-foreground/60" />
        <div className="space-y-1 max-w-xs">
          <div className="text-[13px] font-medium text-foreground">
            {t("imageMatch.emptyTitle")}
          </div>
          <p className="text-[11.5px] text-muted-foreground leading-relaxed">
            {t("imageMatch.emptyDesc")}
          </p>
        </div>
        <span className="inline-flex items-center rounded border border-border/80 bg-background/70 px-2 py-0.5 text-[11px] font-mono text-muted-foreground">
          Ctrl + V
        </span>
      </div>
    </div>
  );

  const renderStageInner = () => (
    <div
      ref={stageRef}
      onPointerDown={handleStagePointerDown}
      onPointerMove={handleStagePointerMove}
      onPointerUp={handleStagePointerUp}
      onPointerLeave={() => setHoveredOcrChar(null)}
      className="relative inline-block select-none touch-none cursor-crosshair"
    >
      <img
        src={imageSrc || ""}
        alt="pasted-font-target"
        draggable={false}
        style={stageImgStyle}
        className={cn(
          "block w-auto h-auto pointer-events-none select-none",
          !stageImgStyle && "max-h-[196px] max-w-full"
        )}
      />
      {hoveredOcrChar && dragState.kind === "none" && (
        <div
          style={{
            left: `${hoveredOcrChar.x * 100}%`,
            top: `${hoveredOcrChar.y * 100}%`,
            width: `${hoveredOcrChar.w * 100}%`,
            height: `${hoveredOcrChar.h * 100}%`,
          }}
          className="absolute pointer-events-none border border-sky-400/85 bg-sky-400/10 rounded-[2px]"
        >
          {hoveredOcrChar.ch && (
            <span className="absolute bottom-full mb-0.5 left-0 whitespace-nowrap pointer-events-none rounded bg-sky-500 px-1 text-[9.5px] font-mono font-semibold leading-4 text-white shadow-sm">
              {hoveredOcrChar.ch}
            </span>
          )}
        </div>
      )}
      {boxes.map((box, idx) => {
        const isActive = box.id === activeBox?.id;
        return (
          <div
            key={box.id}
            style={{
              left: `${box.x * 100}%`,
              top: `${box.y * 100}%`,
              width: `${box.w * 100}%`,
              height: `${box.h * 100}%`,
            }}
            className={cn(
              "absolute transition-opacity",
              isActive
                ? "border-[1.5px] border-white/95 bg-white/[0.06] shadow-[0_0_0_9999px_rgba(0,0,0,0.32)]"
                : "border border-dashed border-white/45 opacity-80"
            )}
          >
            <span
              className={cn(
                "absolute bottom-full mb-0.5 left-0 whitespace-nowrap pointer-events-none rounded px-1 py-0 text-[9.5px] font-mono font-semibold leading-4 shadow-sm",
                isActive ? "bg-white text-neutral-950" : "bg-neutral-800/90 text-white/85"
              )}
            >
              {idx + 1}
              {box.ch.trim() ? ` ${box.ch.trim()[0]}` : ""}
            </span>
            {isActive && (
              <>
                <span className="absolute -left-1 -top-1 w-2 h-2 rounded-full bg-white border border-neutral-900/70 shadow cursor-nwse-resize" />
                <span className="absolute -right-1 -top-1 w-2 h-2 rounded-full bg-white border border-neutral-900/70 shadow cursor-nesw-resize" />
                <span className="absolute -left-1 -bottom-1 w-2 h-2 rounded-full bg-white border border-neutral-900/70 shadow cursor-nesw-resize" />
                <span className="absolute -right-1 -bottom-1 w-2 h-2 rounded-full bg-white border border-neutral-900/70 shadow cursor-nwse-resize" />
              </>
            )}
          </div>
        );
      })}
    </div>
  );

  const renderCropCanvasSection = (compact: boolean) => (
    <div
      onDragOver={(e) => {
        e.preventDefault();
        e.stopPropagation();
      }}
      onDrop={(e) => {
        e.preventDefault();
        e.stopPropagation();
        void handleFilePicked(e.dataTransfer.files?.[0]);
      }}
      className={cn(
        "flex flex-col",
        compact ? "flex-1 min-h-[168px] px-3 pt-2.5 pb-2 gap-1.5 overflow-hidden" : "p-3 gap-2"
      )}
    >
      <div className="flex items-center justify-between gap-2 text-[11px] text-muted-foreground shrink-0">
        <span className="font-mono text-[10.5px] opacity-65 truncate">
          {imgSize.w > 0 ? `${imgSize.w}×${imgSize.h}` : t("imageMatch.cropGuide")}
        </span>
        <div className="flex items-center gap-1 shrink-0">
          {boxes.length > 1 &&
            boxes.map((b, idx) => (
              <button
                key={b.id}
                type="button"
                onClick={() => setActiveBoxId(b.id)}
                className={cn(
                  "inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[10.5px] font-mono transition-colors",
                  b.id === activeBox?.id
                    ? "bg-foreground text-background font-semibold"
                    : "bg-muted/70 text-muted-foreground hover:text-foreground"
                )}
              >
                {idx + 1}
                {b.ch.trim() ? ` ${b.ch.trim()[0]}` : ""}
              </button>
            ))}
          <button
            type="button"
            disabled={!loadedImg || ocrBusy}
            onClick={() => {
              if (!loadedImg) return;
              userEditedCharsRef.current = false;
              if (ocrConfig?.autoRecognize === false) {
                runAutoDetectBoxes(loadedImg, {
                  polarity,
                  threshold,
                  rotationDeg,
                  preserveChars: false,
                  notify: true,
                });
                return;
              }
              const visualAll = detectCharacterBoxes(loadedImg, {
                polarity,
                threshold,
                rotationDeg,
                maxBoxes: 24,
              });
              setVisualAllBoxes(visualAll);
              void runOcrRecognition(loadedImg, {
                autoFill: true,
                manual: true,
                polarity,
                threshold,
                rotationDeg,
                visualAll,
              });
            }}
            className="inline-flex items-center gap-1 rounded-md px-2 py-0.5 text-[11px] text-muted-foreground hover:bg-muted/80 hover:text-foreground disabled:opacity-40 transition-colors"
            title={t("imageMatch.autoDetect")}
          >
            {ocrBusy ? <Loader2 className="w-3 h-3 animate-spin" /> : <Wand2 className="w-3 h-3" />}
            {t("imageMatch.autoDetect")}
          </button>
          {boxes.length < 3 && (
            <button
              type="button"
              onClick={handleAddBox}
              className="inline-flex items-center justify-center h-5 w-5 rounded-md text-muted-foreground hover:bg-muted/80 hover:text-foreground transition-colors"
              title={t("imageMatch.addBox")}
            >
              <Plus className="w-3 h-3" />
            </button>
          )}
          {boxes.length > 1 && activeBox && (
            <button
              type="button"
              onClick={() => handleRemoveBox(activeBox.id)}
              className="inline-flex items-center justify-center h-5 w-5 rounded-md text-muted-foreground hover:bg-muted/80 hover:text-foreground transition-colors"
              title={t("imageMatch.removeBox")}
            >
              <Trash2 className="w-3 h-3" />
            </button>
          )}
        </div>
      </div>

      {compact ? (
        <div
          ref={setStageContainerEl}
          className="relative flex-1 min-h-[116px] rounded-lg bg-[#0d0f13] overflow-hidden"
        >
          <div className="absolute inset-0 flex items-center justify-center pt-5 pb-3 px-4">
            {renderStageInner()}
          </div>
        </div>
      ) : (
        <div
          ref={setStageContainerEl}
          className="relative flex items-center justify-center rounded-lg bg-[#0d0f13] overflow-hidden min-h-[152px] max-h-[228px] pt-5 pb-3 px-4"
        >
          {renderStageInner()}
        </div>
      )}

      {/* Minimal Neutral Polarity + Collapsible Adjust */}
      <div className="space-y-1.5 text-[11px] text-muted-foreground shrink-0">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center rounded-md bg-muted/55 p-0.5">
            {(
              [
                { id: "auto", label: t("imageMatch.polarityAuto") },
                { id: "dark_on_light", label: t("imageMatch.polarityLightBg") },
                { id: "light_on_dark", label: t("imageMatch.polarityDarkBg") },
              ] as const
            ).map((opt) => (
              <button
                key={opt.id}
                type="button"
                onClick={() => setPolarity(opt.id)}
                className={cn(
                  "px-2 py-0.5 rounded text-[11px] transition-colors",
                  polarity === opt.id
                    ? "bg-card text-foreground font-medium shadow-sm"
                    : "hover:text-foreground"
                )}
              >
                {opt.label}
              </button>
            ))}
          </div>

          <button
            type="button"
            onClick={() => setShowAdjustments((v) => !v)}
            className={cn(
              "inline-flex items-center gap-1 rounded-md px-2 py-0.5 text-[11px] transition-colors",
              showAdjustments || threshold !== null || rotationDeg !== 0
                ? "bg-muted text-foreground font-medium"
                : "text-muted-foreground hover:bg-muted/60 hover:text-foreground"
            )}
          >
            <SlidersHorizontal className="w-3 h-3" />
            <span>{t("imageMatch.adjust")}</span>
          </button>
        </div>

        {showAdjustments && (
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 rounded-lg bg-muted/40 px-2.5 py-1.5">
            <div className="flex items-center gap-1.5">
              <span>{t("imageMatch.threshold")}</span>
              <input
                type="range"
                min={24}
                max={232}
                value={threshold ?? activePreprocessed?.usedThreshold ?? 128}
                onChange={(e) => setThreshold(Number(e.target.value))}
                className="w-20 accent-foreground"
              />
              {threshold !== null && (
                <button
                  type="button"
                  onClick={() => setThreshold(null)}
                  className="text-[11px] text-foreground/80 hover:underline"
                >
                  {t("imageMatch.auto")}
                </button>
              )}
            </div>

            <div className="flex items-center gap-1.5">
              <span>{t("imageMatch.rotate")}</span>
              <input
                type="range"
                min={-15}
                max={15}
                step={0.5}
                value={rotationDeg}
                onChange={(e) => setRotationDeg(Number(e.target.value))}
                className="w-20 accent-foreground"
              />
              <span className="w-8 font-mono text-right">{rotationDeg}°</span>
              {rotationDeg !== 0 && (
                <button
                  type="button"
                  onClick={() => setRotationDeg(0)}
                  className="p-0.5 rounded hover:bg-accent text-muted-foreground hover:text-foreground"
                >
                  <RotateCcw className="w-3 h-3" />
                </button>
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  );

  const renderCharCards = (compact: boolean) => (
    <div className={cn("flex items-start shrink-0", compact ? "gap-1.5" : "flex-wrap gap-2")}>
      {boxes.map((box, idx) => {
        const prep = preprocessedMap[box.id];
        const isActive = box.id === activeBox?.id;
        return (
          <div
            key={box.id}
            onClick={() => setActiveBoxId(box.id)}
            className={cn(
              "flex flex-col items-center rounded-xl border cursor-pointer transition-colors",
              compact
                ? isNarrowLayout
                  ? "gap-1 p-1 w-[68px]"
                  : "gap-1 p-1.5 w-[74px]"
                : "gap-1.5 p-1.5 w-[80px]",
              isActive
                ? "border-foreground/45 bg-card/80"
                : "border-border/55 bg-transparent hover:border-border"
            )}
          >
            <div
              className={cn(
                "relative rounded-lg bg-white flex items-center justify-center overflow-hidden",
                compact
                  ? isNarrowLayout
                    ? "w-[52px] h-[52px]"
                    : "w-[56px] h-[56px]"
                  : "w-[62px] h-[62px]"
              )}
            >
              <span
                className={cn(
                  "absolute top-0.5 left-0.5 rounded px-1 text-[9px] font-mono font-semibold leading-3.5",
                  isActive ? "bg-neutral-900 text-white" : "bg-neutral-200 text-neutral-600"
                )}
              >
                {idx + 1}
              </span>
              {prep?.previewDataUrl ? (
                <img
                  src={prep.previewDataUrl}
                  alt={`glyph-${idx + 1}`}
                  className={cn(
                    "object-contain",
                    compact
                      ? isNarrowLayout
                        ? "w-[44px] h-[44px]"
                        : "w-[48px] h-[48px]"
                      : "w-[54px] h-[54px]"
                  )}
                />
              ) : (
                <span className="text-[10px] text-neutral-400">{t("imageMatch.noInk")}</span>
              )}
            </div>
            <input
              ref={(el) => {
                charInputRefs.current[box.id] = el;
              }}
              type="text"
              value={draftChars[box.id] !== undefined ? draftChars[box.id] : box.ch}
              placeholder={t("imageMatch.charPlaceholder")}
              onFocus={() => setActiveBoxId(box.id)}
              onCompositionStart={() => {
                composingBoxRef.current[box.id] = true;
              }}
              onCompositionEnd={(e) => {
                composingBoxRef.current[box.id] = false;
                const raw = e.currentTarget.value;
                const chars = Array.from(raw.replace(/\s+/g, ""));
                const single = chars.length > 0 ? chars[chars.length - 1] : "";
                setDraftChars((prev) => {
                  if (prev[box.id] === undefined) return prev;
                  const next = { ...prev };
                  delete next[box.id];
                  return next;
                });
                userEditedCharsRef.current = true;
                setBoxes((prev) =>
                  prev.map((item) => (item.id === box.id ? { ...item, ch: single } : item))
                );
              }}
              onChange={(e) => {
                const raw = e.target.value;
                const isComposing =
                  Boolean(composingBoxRef.current[box.id]) ||
                  Boolean((e.nativeEvent as InputEvent | undefined)?.isComposing);
                if (isComposing) {
                  setDraftChars((prev) => ({ ...prev, [box.id]: raw }));
                  return;
                }
                setDraftChars((prev) => {
                  if (prev[box.id] === undefined) return prev;
                  const next = { ...prev };
                  delete next[box.id];
                  return next;
                });
                const chars = Array.from(raw.replace(/\s+/g, ""));
                const single = chars.length > 0 ? chars[chars.length - 1] : "";
                userEditedCharsRef.current = true;
                setBoxes((prev) =>
                  prev.map((item) => (item.id === box.id ? { ...item, ch: single } : item))
                );
              }}
              onBlur={() => {
                composingBoxRef.current[box.id] = false;
                setDraftChars((prev) => {
                  if (prev[box.id] === undefined) return prev;
                  const next = { ...prev };
                  delete next[box.id];
                  return next;
                });
              }}
              onKeyDown={(e) => {
                if (
                  e.nativeEvent.isComposing ||
                  composingBoxRef.current[box.id] ||
                  e.keyCode === 229
                ) {
                  return;
                }
                if (e.key === "Enter" && readySamples.length > 0) {
                  e.preventDefault();
                  void runMatch();
                }
              }}
              className={cn(
                "w-full rounded-md border border-border/80 bg-background px-1 text-center font-semibold text-foreground focus:border-foreground/60 focus:outline-none",
                compact ? "h-6 text-[13px]" : "h-7 text-[14px]"
              )}
            />
          </div>
        );
      })}
    </div>
  );

  const renderOcrPanel = (mode: "desktop" | "compact-side" | "narrow") => (
    <div
      className={cn(
        "rounded-lg border border-border/55 bg-background/45 flex flex-col",
        mode === "desktop"
          ? "px-2.5 py-2 space-y-1.5"
          : mode === "compact-side"
            ? "flex-1 min-w-0 px-2.5 py-1.5 gap-1.5 justify-between"
            : "px-2 py-1.5 gap-1"
      )}
    >
      <div className="flex flex-wrap items-center justify-between gap-x-1.5 gap-y-1 text-[11px] text-muted-foreground">
        <div className="flex items-center gap-1.5 min-w-0">
          {ocrBusy || ocrAiBusy ? (
            <Loader2 className="w-3 h-3 animate-spin text-foreground/75 shrink-0" />
          ) : (
            <ScanText className="w-3 h-3 shrink-0" />
          )}
          <span className="font-medium text-foreground/85 shrink-0">
            {ocrBusy || ocrAiBusy ? t("imageMatch.ocrRecognizing") : t("imageMatch.ocrTextTitle")}
          </span>
          {ocrResult && !ocrBusy && !ocrAiBusy && (
            <span className="truncate max-w-[128px] rounded bg-muted/65 px-1.5 py-0.2 text-[10px] font-mono text-muted-foreground">
              {formatOcrEngineLabel(ocrResult.engineUsed, locale.startsWith("zh") ? "zh" : "en")}
              {ocrResult.durationMs > 0 ? ` · ${ocrResult.durationMs}ms` : ""}
            </span>
          )}
        </div>

        <div className="flex items-center gap-0.5 shrink-0 ml-auto">
          {Math.max(visualAllBoxes.length, ocrResult?.allChars.length ?? 0) > 3 && (
            <button
              type="button"
              onClick={handleCycleOcrChars}
              title={t("imageMatch.ocrCycleChars")}
              className="inline-flex items-center gap-0.5 rounded px-1 py-0.5 text-[10.5px] text-muted-foreground hover:bg-muted/80 hover:text-foreground transition-colors"
            >
              <RefreshCw className="w-2.5 h-2.5" />
              {mode !== "narrow" && <span>{t("imageMatch.ocrCycleChars")}</span>}
            </button>
          )}
          {ocrText.trim().length > 0 && (
            <>
              <button
                type="button"
                onClick={handleApplyManualTextSplit}
                title={t("imageMatch.ocrApplyTextSplitTip")}
                className="inline-flex items-center gap-0.5 rounded px-1.5 py-0.5 text-[10.5px] font-medium text-foreground/85 bg-muted/65 hover:bg-muted transition-colors"
              >
                <span>{t("imageMatch.ocrApplyTextSplit")}</span>
              </button>
              <button
                type="button"
                onClick={() => void handleCopyOcrText()}
                title={t("imageMatch.ocrCopy")}
                className="inline-flex h-5 w-5 items-center justify-center rounded text-muted-foreground hover:bg-muted/80 hover:text-foreground transition-colors"
              >
                {ocrCopied ? (
                  <Check className="w-3 h-3 text-emerald-500" />
                ) : (
                  <Copy className="w-3 h-3" />
                )}
              </button>
              {onSetPreviewText && (
                <button
                  type="button"
                  onClick={handleUseOcrAsPreview}
                  title={t("imageMatch.ocrSetPreview")}
                  className="inline-flex items-center gap-0.5 rounded px-1 py-0.5 text-[10.5px] text-muted-foreground hover:bg-muted/80 hover:text-foreground transition-colors"
                >
                  <Type className="w-2.5 h-2.5" />
                  {mode !== "narrow" && <span>{t("imageMatch.ocrSetPreview")}</span>}
                </button>
              )}
            </>
          )}
          <button
            type="button"
            disabled={!loadedImg || ocrBusy || ocrAiBusy}
            onClick={() => {
              if (!loadedImg) return;
              void runOcrRecognition(loadedImg, {
                autoFill: true,
                manual: true,
                polarity,
                threshold,
                rotationDeg,
              });
            }}
            title={t("imageMatch.ocrRerun")}
            className="inline-flex items-center gap-0.5 rounded px-1 py-0.5 text-[10.5px] text-muted-foreground hover:bg-muted/80 hover:text-foreground disabled:opacity-40 transition-colors"
          >
            <ScanText className="w-2.5 h-2.5" />
            {mode !== "narrow" && <span>{t("imageMatch.ocrRerun")}</span>}
          </button>
          {aiReady && (
            <button
              type="button"
              disabled={!loadedImg || ocrBusy || ocrAiBusy}
              onClick={() => void handleRunAiOcr()}
              title={t("imageMatch.ocrAiBoostTip")}
              className="inline-flex items-center gap-0.5 rounded px-1 py-0.5 text-[10.5px] text-muted-foreground hover:bg-muted/80 hover:text-foreground disabled:opacity-40 transition-colors"
            >
              <Sparkles className="w-2.5 h-2.5" />
              {mode !== "narrow" && <span>{t("imageMatch.ocrAiBoost")}</span>}
            </button>
          )}
        </div>
      </div>

      {!ocrBusy && !ocrAiBusy && (
        <>
          <textarea
            value={ocrText}
            onChange={(e) => setOcrText(e.target.value)}
            onKeyDown={(e) => {
              if ((e.ctrlKey || e.metaKey) && e.key === "Enter" && ocrText.trim().length > 0) {
                e.preventDefault();
                handleApplyManualTextSplit();
              }
            }}
            placeholder={t("imageMatch.ocrManualPlaceholder")}
            rows={
              mode === "desktop"
                ? Math.min(3, Math.max(1, ocrText.split(/\r?\n/).length))
                : mode === "compact-side"
                  ? 2
                  : 1
            }
            spellCheck={false}
            className={cn(
              "w-full rounded-md border border-border/50 bg-background/80 px-2 py-1 text-[12px] text-foreground placeholder:text-muted-foreground/60 focus:border-foreground/50 focus:outline-none",
              mode === "desktop"
                ? "resize-y leading-relaxed"
                : mode === "compact-side"
                  ? "flex-1 min-h-[38px] max-h-[58px] resize-none leading-snug"
                  : "min-h-[30px] max-h-[44px] resize-none leading-snug"
            )}
          />
          {mode !== "narrow" && clickableGlyphs.length > 0 && (
            <div className="text-[10.5px] text-muted-foreground/75 truncate">
              {t("imageMatch.ocrClickHint")}
            </div>
          )}
        </>
      )}

      {ocrResult?.warnings && ocrResult.warnings.length > 0 && (
        <div className="text-[10.5px] leading-snug text-amber-600 dark:text-amber-400">
          {ocrResult.warnings[0]}
        </div>
      )}
    </div>
  );

  const renderScopeAndMatchBar = (compactFooter: boolean) => (
    <div
      className={cn(
        "flex flex-wrap items-center justify-between gap-2",
        compactFooter && "px-3 py-2 border-t border-border/70 bg-background/80 shrink-0"
      )}
    >
      <div
        className={cn(
          "flex items-center gap-0.5 rounded-md bg-muted/55 p-0.5",
          compactFooter && isNarrowLayout && "w-full justify-between"
        )}
      >
        {scopeOptions.map((opt) => (
          <button
            key={opt.id}
            type="button"
            onClick={() => setScope(opt.id)}
            className={cn(
              "rounded py-1 text-[11px] transition-colors whitespace-nowrap",
              compactFooter && isNarrowLayout ? "flex-1 px-1.5 text-center" : "px-2",
              scope === opt.id
                ? "bg-card text-foreground font-medium shadow-sm"
                : "text-muted-foreground hover:text-foreground"
            )}
          >
            {compactFooter && isNarrowLayout ? opt.shortLabel : opt.label}
          </button>
        ))}
      </div>

      <Button
        type="button"
        size="sm"
        disabled={matching || readySamples.length === 0}
        onClick={() => void runMatch()}
        className={cn("h-7 px-3.5 text-[12px]", compactFooter && isNarrowLayout && "w-full")}
      >
        {matching ? (
          <Loader2 className="w-3.5 h-3.5 animate-spin" />
        ) : (
          <ScanSearch className="w-3.5 h-3.5" />
        )}
        {matching ? t("imageMatch.matching") : t("imageMatch.startMatch")}
      </Button>
    </div>
  );

  const renderOverlayCanvasBox = () => {
    if (!activeOverlaySample) return null;
    return (
      <div
        onPointerDown={(e) => {
          if (!activeOverlaySvg) return;
          (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
          overlayDragRef.current = {
            startX: e.clientX,
            startY: e.clientY,
            origX: overlayOffset.x,
            origY: overlayOffset.y,
          };
        }}
        onPointerMove={(e) => {
          if (!overlayDragRef.current) return;
          setOverlayOffset({
            x: overlayDragRef.current.origX + (e.clientX - overlayDragRef.current.startX),
            y: overlayDragRef.current.origY + (e.clientY - overlayDragRef.current.startY),
          });
        }}
        onPointerUp={(e) => {
          overlayDragRef.current = null;
          try {
            (e.currentTarget as HTMLElement).releasePointerCapture(e.pointerId);
          } catch {
            // ignore
          }
        }}
        style={{ width: overlayCanvasPx, height: overlayCanvasPx }}
        className="relative shrink-0 rounded-xl border border-border/65 overflow-hidden select-none touch-none cursor-grab active:cursor-grabbing bg-[#0d0f13] flex items-center justify-center"
        title={t("imageMatch.overlayDragTip")}
      >
        <img
          src={
            overlayBackdrop === "raw"
              ? activeOverlaySample.rawCropDataUrl
              : activeOverlaySample.previewDataUrl
          }
          alt="crop-backdrop"
          draggable={false}
          style={{ width: overlayCanvasPx, height: overlayCanvasPx }}
          className="object-contain pointer-events-none select-none"
        />
        {activeOverlaySvg ? (
          <svg
            width={overlaySvgSize.w}
            height={overlaySvgSize.h}
            viewBox={`0 0 ${activeOverlaySvg.viewWidth} ${activeOverlaySvg.viewHeight}`}
            overflow="visible"
            style={{
              opacity: overlayOpacity,
              transform: `translate(${overlayOffset.x}px, ${overlayOffset.y}px) scale(${overlayScale})`,
            }}
            className="absolute pointer-events-none"
          >
            <path
              d={activeOverlaySvg.pathD}
              fill={overlayStyle === "outline" ? "none" : overlayColor}
              stroke={overlayStyle === "outline" ? overlayColor : "none"}
              strokeWidth={overlayStyle === "outline" ? 1.75 : 0}
              strokeLinejoin="round"
              strokeLinecap="round"
              vectorEffect="non-scaling-stroke"
            />
          </svg>
        ) : (
          <div className="absolute inset-0 bg-black/55 flex items-center justify-center p-2.5 text-center text-[10.5px] leading-snug text-white/90">
            {t("imageMatch.noOverlayYet")}
          </div>
        )}
      </div>
    );
  };

  const renderOverlayControls = (compact: boolean) => (
    <div
      className={cn(
        "text-[11px] text-muted-foreground",
        compact ? "w-full space-y-1.5" : "flex-1 min-w-[148px] space-y-2.5"
      )}
    >
      <div className="flex flex-wrap items-center gap-1.5">
        <div className="flex items-center rounded bg-muted/55 p-0.5">
          <button
            type="button"
            onClick={() => setOverlayBackdrop("raw")}
            className={cn(
              "px-2 py-0.5 rounded text-[10.5px]",
              overlayBackdrop === "raw"
                ? "bg-card text-foreground font-medium shadow-sm"
                : "text-muted-foreground"
            )}
          >
            {t("imageMatch.backdropRaw")}
          </button>
          <button
            type="button"
            onClick={() => setOverlayBackdrop("binary")}
            className={cn(
              "px-2 py-0.5 rounded text-[10.5px]",
              overlayBackdrop === "binary"
                ? "bg-card text-foreground font-medium shadow-sm"
                : "text-muted-foreground"
            )}
          >
            {t("imageMatch.backdropBinary")}
          </button>
        </div>

        {compact && (
          <div className="flex items-center rounded bg-muted/55 p-0.5">
            <button
              type="button"
              onClick={() => {
                setOverlayStyle("outline");
                if (overlayOpacity < 0.85) setOverlayOpacity(1);
              }}
              className={cn(
                "px-2 py-0.5 rounded text-[10.5px]",
                overlayStyle === "outline"
                  ? "bg-card text-foreground font-medium shadow-sm"
                  : "text-muted-foreground"
              )}
            >
              {t("imageMatch.styleOutline")}
            </button>
            <button
              type="button"
              onClick={() => {
                setOverlayStyle("fill");
                if (overlayOpacity > 0.85) setOverlayOpacity(0.65);
              }}
              className={cn(
                "px-2 py-0.5 rounded text-[10.5px]",
                overlayStyle === "fill"
                  ? "bg-card text-foreground font-medium shadow-sm"
                  : "text-muted-foreground"
              )}
            >
              {t("imageMatch.styleFill")}
            </button>
          </div>
        )}

        <div className="ml-auto flex items-center gap-1.5">
          <button
            type="button"
            onClick={() => setOverlayColor("#ef4444")}
            className={cn(
              "w-3 h-3 rounded-full bg-[#ef4444] transition-opacity",
              overlayColor === "#ef4444"
                ? "opacity-100 ring-1 ring-offset-1 ring-offset-background ring-foreground/60"
                : "opacity-45 hover:opacity-80"
            )}
          />
          <button
            type="button"
            onClick={() => setOverlayColor("#06b6d4")}
            className={cn(
              "w-3 h-3 rounded-full bg-[#38bdf8] transition-opacity",
              overlayColor === "#06b6d4"
                ? "opacity-100 ring-1 ring-offset-1 ring-offset-background ring-foreground/60"
                : "opacity-45 hover:opacity-80"
            )}
          />
        </div>
      </div>

      {!compact && (
        <div className="flex items-center gap-1">
          <div className="flex items-center rounded bg-muted/55 p-0.5">
            <button
              type="button"
              onClick={() => {
                setOverlayStyle("outline");
                if (overlayOpacity < 0.85) setOverlayOpacity(1);
              }}
              className={cn(
                "px-2 py-0.5 rounded text-[10.5px]",
                overlayStyle === "outline"
                  ? "bg-card text-foreground font-medium shadow-sm"
                  : "text-muted-foreground"
              )}
            >
              {t("imageMatch.styleOutline")}
            </button>
            <button
              type="button"
              onClick={() => {
                setOverlayStyle("fill");
                if (overlayOpacity > 0.85) setOverlayOpacity(0.65);
              }}
              className={cn(
                "px-2 py-0.5 rounded text-[10.5px]",
                overlayStyle === "fill"
                  ? "bg-card text-foreground font-medium shadow-sm"
                  : "text-muted-foreground"
              )}
            >
              {t("imageMatch.styleFill")}
            </button>
          </div>
        </div>
      )}

      <div className="flex items-center gap-2">
        <span className={cn("opacity-75 shrink-0", compact ? "w-9 text-[10.5px]" : "w-10")}>
          {t("imageMatch.opacity")}
        </span>
        <input
          type="range"
          min={0.1}
          max={1}
          step={0.05}
          value={overlayOpacity}
          onChange={(e) => setOverlayOpacity(Number(e.target.value))}
          className="flex-1 min-w-0 accent-foreground"
        />
        <span className="w-8 text-right font-mono text-[10.5px] opacity-75 shrink-0">
          {Math.round(overlayOpacity * 100)}%
        </span>
      </div>
      <div className="flex items-center gap-2">
        <span className={cn("opacity-75 shrink-0", compact ? "w-9 text-[10.5px]" : "w-10")}>
          {t("imageMatch.scale")}
        </span>
        <input
          type="range"
          min={0.75}
          max={1.35}
          step={0.02}
          value={overlayScale}
          onChange={(e) => setOverlayScale(Number(e.target.value))}
          className="flex-1 min-w-0 accent-foreground"
        />
        <span className="w-8 text-right font-mono text-[10.5px] opacity-75 shrink-0">
          {Math.round(overlayScale * 100)}%
        </span>
      </div>
      {(overlayOffset.x !== 0 || overlayOffset.y !== 0 || overlayScale !== 1.0) && (
        <button
          type="button"
          onClick={() => {
            setOverlayOffset({ x: 0, y: 0 });
            setOverlayScale(1.0);
          }}
          className="inline-flex items-center gap-1 text-[10.5px] text-foreground/80 hover:underline"
        >
          <RotateCcw className="w-3 h-3" />
          {t("imageMatch.resetOverlay")}
        </button>
      )}
    </div>
  );

  const renderOverlayInspector = (variant: "desktop" | "compact-sidebar" | "narrow-strip") => {
    if (!selectedCandidate || !activeOverlaySample) return null;

    const charAndModeControls = (
      <div className="flex items-center justify-between gap-1.5">
        {readySamples.length > 1 ? (
          <div className="flex items-center gap-0.5 rounded bg-muted/55 p-0.5">
            {readySamples.map((rs, idx) => (
              <button
                key={`${rs.sample.ch}-${idx}`}
                type="button"
                onClick={() => setOverlayBoxIdx(idx)}
                className={cn(
                  "px-1.5 py-0.5 rounded text-[10.5px]",
                  overlayBoxIdx === idx
                    ? "bg-card text-foreground font-medium shadow-sm"
                    : "text-muted-foreground"
                )}
              >
                {rs.sample.ch}
              </button>
            ))}
          </div>
        ) : (
          <span />
        )}
        <div className="flex items-center gap-0.5 rounded bg-muted/55 p-0.5 shrink-0">
          <button
            type="button"
            onClick={() => setOverlayMode("overlay")}
            className={cn(
              "px-1.5 py-0.5 rounded text-[10.5px]",
              overlayMode === "overlay"
                ? "bg-card text-foreground font-medium shadow-sm"
                : "text-muted-foreground"
            )}
          >
            {t("imageMatch.modeOverlay")}
          </button>
          <button
            type="button"
            onClick={() => setOverlayMode("side_by_side")}
            className={cn(
              "px-1.5 py-0.5 rounded text-[10.5px]",
              overlayMode === "side_by_side"
                ? "bg-card text-foreground font-medium shadow-sm"
                : "text-muted-foreground"
            )}
          >
            {t("imageMatch.modeSideBySide")}
          </button>
        </div>
      </div>
    );

    const renderSideBySideBody = (
      gridClass: string,
      tileClass: string,
      wrapperClass = "space-y-2"
    ) => (
      <div className={wrapperClass}>
        <div className={gridClass}>
          <div className={tileClass}>
            <img
              src={
                overlayBackdrop === "raw"
                  ? activeOverlaySample.rawCropDataUrl
                  : activeOverlaySample.previewDataUrl
              }
              alt="crop-left"
              className="w-full h-full object-contain"
            />
          </div>
          <div className={tileClass}>
            {activeOverlaySvg ? (
              <svg
                viewBox={`0 0 ${activeOverlaySvg.viewWidth} ${activeOverlaySvg.viewHeight}`}
                preserveAspectRatio="xMidYMid meet"
                className="w-[87.5%] h-[87.5%]"
              >
                <path d={activeOverlaySvg.pathD} fill="#111827" />
              </svg>
            ) : (
              <span className="text-[10.5px] text-neutral-500 px-2 text-center">
                {t("imageMatch.noOverlayYet")}
              </span>
            )}
          </div>
        </div>
        <div className="flex items-center rounded bg-muted/55 p-0.5 w-fit">
          <button
            type="button"
            onClick={() => setOverlayBackdrop("raw")}
            className={cn(
              "px-2 py-0.5 rounded text-[10.5px]",
              overlayBackdrop === "raw"
                ? "bg-card text-foreground font-medium shadow-sm"
                : "text-muted-foreground"
            )}
          >
            {t("imageMatch.backdropRaw")}
          </button>
          <button
            type="button"
            onClick={() => setOverlayBackdrop("binary")}
            className={cn(
              "px-2 py-0.5 rounded text-[10.5px]",
              overlayBackdrop === "binary"
                ? "bg-card text-foreground font-medium shadow-sm"
                : "text-muted-foreground"
            )}
          >
            {t("imageMatch.backdropBinary")}
          </button>
        </div>
      </div>
    );

    if (variant === "narrow-strip") {
      return (
        <div className="shrink-0 border-b border-border/70 bg-surface/35">
          <div className="flex items-center justify-between gap-1.5 px-3 py-1.5">
            <div className="flex items-center gap-1.5 text-[11.5px] min-w-0">
              <Layers className="w-3.5 h-3.5 text-muted-foreground shrink-0" />
              <span className="font-medium text-foreground truncate">
                {selectedCandidate.font.familyZh || selectedCandidate.font.displayName}
              </span>
              <span className="shrink-0 rounded bg-muted/75 px-1 py-0.5 text-[10px] font-mono tabular-nums text-foreground/85">
                #{Math.max(1, selectedCandidateIndex + 1)} · {selectedCandidate.score.toFixed(1)}%
              </span>
            </div>
            <button
              type="button"
              onClick={() => setNarrowOverlayExpanded((v) => !v)}
              title={
                narrowOverlayExpanded
                  ? t("imageMatch.collapseOverlay")
                  : t("imageMatch.expandOverlay")
              }
              className="inline-flex h-6 w-6 items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground shrink-0 transition-colors"
            >
              {narrowOverlayExpanded ? (
                <ChevronUp className="w-3.5 h-3.5" />
              ) : (
                <ChevronDown className="w-3.5 h-3.5" />
              )}
            </button>
          </div>

          {narrowOverlayExpanded && (
            <div className="px-3 pb-2.5 space-y-2">
              {charAndModeControls}
              {overlayMode === "overlay" ? (
                <div className="flex items-center gap-2.5">
                  {renderOverlayCanvasBox()}
                  <div className="flex-1 min-w-0">{renderOverlayControls(true)}</div>
                </div>
              ) : (
                renderSideBySideBody(
                  "grid grid-cols-2 gap-2 max-w-[236px]",
                  "aspect-square w-full rounded-lg border border-border/65 overflow-hidden bg-white flex items-center justify-center",
                  "space-y-1.5"
                )
              )}
            </div>
          )}
        </div>
      );
    }

    if (variant === "compact-sidebar") {
      return (
        <div className="p-3 space-y-2">
          <div className="flex items-center gap-1.5 text-[12px] min-w-0">
            <Layers className="w-3.5 h-3.5 text-muted-foreground shrink-0" />
            <span className="font-medium text-foreground truncate flex-1">
              {selectedCandidate.font.familyZh || selectedCandidate.font.displayName}
            </span>
            <span className="shrink-0 rounded bg-muted/75 px-1.5 py-0.5 text-[10.5px] font-mono tabular-nums text-foreground/85">
              #{Math.max(1, selectedCandidateIndex + 1)} · {selectedCandidate.score.toFixed(1)}%
            </span>
          </div>

          {charAndModeControls}

          {overlayMode === "overlay" ? (
            <div className="flex flex-col items-center gap-2.5 pt-0.5">
              {renderOverlayCanvasBox()}
              {renderOverlayControls(true)}
            </div>
          ) : (
            renderSideBySideBody(
              "grid grid-cols-2 gap-2",
              "aspect-square w-full rounded-xl border border-border/65 overflow-hidden bg-white flex items-center justify-center",
              "space-y-2 pt-0.5"
            )
          )}
        </div>
      );
    }

    // Desktop left-column section
    return (
      <div className="p-3 space-y-2.5">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-1.5 text-[12px] min-w-0">
            <Layers className="w-3.5 h-3.5 text-muted-foreground shrink-0" />
            <span className="font-medium text-foreground truncate">
              {selectedCandidate.font.familyZh || selectedCandidate.font.displayName}
            </span>
            <span className="shrink-0 rounded bg-muted/75 px-1.5 py-0.5 text-[10.5px] font-mono tabular-nums text-foreground/85">
              #{Math.max(1, selectedCandidateIndex + 1)} · {selectedCandidate.score.toFixed(1)}%
            </span>
          </div>

          <div className="flex items-center gap-1 shrink-0">{charAndModeControls}</div>
        </div>

        {overlayMode === "overlay" ? (
          <div className="flex flex-wrap sm:flex-nowrap items-center gap-3.5">
            {renderOverlayCanvasBox()}
            {renderOverlayControls(false)}
          </div>
        ) : (
          renderSideBySideBody(
            "grid grid-cols-2 gap-2.5",
            "aspect-square w-full max-w-[196px] mx-auto rounded-xl border border-border/65 overflow-hidden bg-white flex items-center justify-center"
          )
        )}
      </div>
    );
  };

  const renderQuickRematchCard = () => (
    <div className="p-3 space-y-2.5">
      <div className="flex items-center justify-between gap-1.5">
        <div className="flex items-center gap-1 min-w-0 flex-wrap">
          {readySamples.map((rs, idx) => (
            <button
              key={`${rs.sample.ch}-${idx}`}
              type="button"
              onClick={() => setOverlayBoxIdx(idx)}
              className={cn(
                "flex items-center gap-1 rounded-md border px-1 py-0.5 transition-colors",
                overlayBoxIdx === idx
                  ? "border-foreground/45 bg-card"
                  : "border-border/55 bg-background/60 hover:border-border"
              )}
              title={rs.sample.ch}
            >
              <span className="w-5 h-5 rounded bg-white flex items-center justify-center overflow-hidden shrink-0">
                <img
                  src={rs.previewDataUrl}
                  alt={rs.sample.ch}
                  className="w-4 h-4 object-contain"
                />
              </span>
              <span className="text-[11px] font-semibold text-foreground pr-0.5 leading-none">
                {rs.sample.ch}
              </span>
            </button>
          ))}
        </div>

        <button
          type="button"
          onClick={() => setCompactTab("crop")}
          className="inline-flex items-center gap-1 rounded-md border border-border/70 bg-background/70 px-2 py-1 text-[11px] text-muted-foreground hover:text-foreground hover:border-foreground/35 shrink-0 transition-colors"
        >
          <Crop className="w-3 h-3" />
          <span>{t("imageMatch.editCrop")}</span>
        </button>
      </div>

      <div className="grid grid-cols-2 gap-0.5 rounded-md bg-muted/55 p-0.5">
        {scopeOptions.map((opt) => (
          <button
            key={opt.id}
            type="button"
            onClick={() => setScope(opt.id)}
            className={cn(
              "rounded px-1.5 py-1 text-[11px] transition-colors truncate",
              scope === opt.id
                ? "bg-card text-foreground font-medium shadow-sm"
                : "text-muted-foreground hover:text-foreground"
            )}
          >
            {opt.shortLabel}
          </button>
        ))}
      </div>

      <Button
        type="button"
        size="sm"
        disabled={matching || readySamples.length === 0}
        onClick={() => void runMatch()}
        className="w-full h-7 text-[11.5px]"
      >
        {matching ? (
          <Loader2 className="w-3.5 h-3.5 animate-spin" />
        ) : (
          <ScanSearch className="w-3.5 h-3.5" />
        )}
        {matching ? t("imageMatch.matching") : t("imageMatch.rematch")}
      </Button>
    </div>
  );

  const renderResultsColumn = (extraClassName?: string) => (
    <div
      className={cn(
        "flex flex-col min-h-0 overflow-hidden bg-background/40",
        extraClassName
      )}
    >
            <div className="relative px-3.5 py-2 border-b border-border flex flex-wrap items-center justify-between gap-2 shrink-0">
              <div
                className="flex items-center gap-2 text-[12px] text-muted-foreground min-w-0"
                title={
                  report
                    ? t("imageMatch.statsSummary", {
                        total: report.totalScanned,
                        local: report.localEvaluated,
                        cloud: report.cloudPreviewEvaluated,
                        ms: report.durationMs,
                      })
                    : undefined
                }
              >
                {matching ? (
                  <span className="inline-flex items-center gap-1.5 text-foreground/90 tabular-nums truncate">
                    <span className="w-1.5 h-1.5 rounded-full bg-primary animate-pulse shrink-0" />
                    <span className="font-medium">{t("imageMatch.liveRanking")}</span>
                    {matchProgress && matchProgress.total > 0 ? (
                      <span className="text-muted-foreground font-mono text-[11px]">
                        {matchProgress.current}/{matchProgress.total}
                      </span>
                    ) : null}
                    <span className="text-muted-foreground/75 font-mono text-[11px]">
                      {(matchElapsedMs / 1000).toFixed(1)}s
                    </span>
                  </span>
                ) : report ? (
                  <span className="tabular-nums">
                    {displayResults.length} 款结果 · {(report.durationMs / 1000).toFixed(1)}s
                  </span>
                ) : displayResults.length > 0 ? (
                  <span className="tabular-nums">{displayResults.length} 款结果</span>
                ) : (
                  <span>{t("imageMatch.resultsPlaceholderTitle")}</span>
                )}
              </div>

              <div className="flex items-center gap-1.5 ml-auto">
                {matching && (
                  <button
                    type="button"
                    onClick={handleCancelMatch}
                    className="inline-flex items-center gap-0.5 rounded-md border border-border bg-surface px-2 py-0.5 text-[11px] text-muted-foreground hover:border-destructive/40 hover:text-destructive transition-colors"
                  >
                    <X className="w-3 h-3" />
                    <span>{t("imageMatch.cancelMatch")}</span>
                  </button>
                )}

                {!matching && report && report.localTotal > report.localEvaluated && (
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    onClick={() => void runMatch({ maxLocal: 0 })}
                    className="h-7 text-[11.5px]"
                  >
                    <ScanSearch className="w-3.5 h-3.5" />
                    {t("imageMatch.scanAllLocal", { total: report.localTotal })}
                  </Button>
                )}

                {!matching &&
                  report &&
                  !report.previewSubsetAllCovered &&
                  deepVerifiableCloudCount > 0 && (
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      onClick={() => void handleDeepVerifyTopCloud()}
                      className="h-7 text-[11.5px]"
                    >
                      <CloudDownload className="w-3.5 h-3.5" />
                      {t("imageMatch.deepVerifyTopCloud")}
                    </Button>
                  )}

                <div className="flex items-center rounded-md bg-muted/55 p-0.5">
                  <button
                    type="button"
                    onClick={() => setResultsViewMode("grid")}
                    title={t("imageMatch.viewGrid")}
                    className={cn(
                      "inline-flex h-6 w-6 items-center justify-center rounded transition-colors",
                      resultsViewMode === "grid"
                        ? "bg-card text-foreground shadow-sm"
                        : "text-muted-foreground hover:text-foreground"
                    )}
                  >
                    <LayoutGrid className="w-3.5 h-3.5" />
                  </button>
                  <button
                    type="button"
                    onClick={() => setResultsViewMode("list")}
                    title={t("imageMatch.viewList")}
                    className={cn(
                      "inline-flex h-6 w-6 items-center justify-center rounded transition-colors",
                      resultsViewMode === "list"
                        ? "bg-card text-foreground shadow-sm"
                        : "text-muted-foreground hover:text-foreground"
                    )}
                  >
                    <List className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>

              {/* Sleek edge progress bar pinned to header bottom while live-ranking */}
              {matching && (
                <div className="absolute left-0 right-0 bottom-0 h-[2px] bg-primary/15 overflow-hidden">
                  {matchProgress && matchProgress.total > 0 ? (
                    <div
                      className="h-full bg-primary transition-all duration-150"
                      style={{
                        width: `${Math.min(
                          100,
                          Math.max(4, Math.round((matchProgress.current / matchProgress.total) * 100))
                        )}%`,
                      }}
                    />
                  ) : (
                    <div className="h-full w-2/5 animate-pulse bg-primary/75" />
                  )}
                </div>
              )}
            </div>

            <div className="flex-1 overflow-y-auto p-3 space-y-2">
              {errorMsg && (
                <div className="rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-2 text-[12px] text-destructive flex items-center gap-2">
                  <AlertCircle className="w-4 h-4 shrink-0" />
                  <span>{errorMsg}</span>
                </div>
              )}

              {!report && !matching && displayResults.length === 0 && !errorMsg && (
                <div className="h-full min-h-[220px] flex flex-col items-center justify-center text-center px-6 text-muted-foreground gap-2">
                  <ScanSearch className="w-8 h-8 opacity-35" />
                  <p className="text-[12px] max-w-xs leading-relaxed opacity-80">
                    {t("imageMatch.resultsEmptyDesc")}
                  </p>
                </div>
              )}

              {matching && displayResults.length === 0 && (
                resultsViewMode === "grid" ? (
                  <div
                    className={cn(
                      "grid gap-2 pt-0.5",
                      readySamples.length <= 1
                        ? "grid-cols-3 min-[880px]:grid-cols-4"
                        : "grid-cols-2 min-[720px]:grid-cols-3"
                    )}
                    aria-hidden="true"
                  >
                    {[0, 1, 2, 3, 4, 5, 6, 7].map((idx) => (
                      <div
                        key={idx}
                        className="rounded-xl border border-border/50 bg-card/45 p-2 space-y-2 animate-pulse"
                      >
                        <div className="flex items-center justify-between">
                          <div className="h-3 w-5 rounded bg-muted" />
                          <div className="h-3 w-8 rounded bg-muted" />
                        </div>
                        <div className="h-[74px] rounded-lg bg-muted/40" />
                        <div className="h-3 w-3/4 rounded bg-muted/60" />
                      </div>
                    ))}
                  </div>
                ) : (
                  <div className="space-y-2 pt-0.5" aria-hidden="true">
                    {[0, 1, 2, 3, 4].map((idx) => (
                      <div
                        key={idx}
                        className="rounded-xl border border-border/60 bg-card/50 p-3 space-y-2.5 animate-pulse"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <div className="flex items-center gap-2">
                            <div className="h-4 w-5 rounded bg-muted" />
                            <div className="h-4 w-28 rounded bg-muted" />
                            <div className="h-4 w-14 rounded bg-muted/70" />
                          </div>
                          <div className="h-5 w-14 rounded-full bg-muted" />
                        </div>
                        <div className="h-7 w-3/4 rounded bg-muted/60" />
                      </div>
                    ))}
                  </div>
                )
              )}

              {report && !matching && displayResults.length === 0 && (
                <div className="h-full min-h-[200px] flex flex-col items-center justify-center text-center px-6 text-muted-foreground gap-2">
                  <AlertCircle className="w-6 h-6 opacity-50" />
                  <p className="text-[12.5px]">{t("imageMatch.noMatches")}</p>
                  {isCompactLayout && (
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      onClick={() => setCompactTab("crop")}
                      className="h-7 text-[11.5px] mt-1"
                    >
                      <Crop className="w-3.5 h-3.5" />
                      {t("imageMatch.editCrop")}
                    </Button>
                  )}
                </div>
              )}

              {displayResults.length > 0 && resultsViewMode === "grid" && (
                <div
                  className={cn(
                    "grid gap-2.5",
                    readySamples.length <= 1
                      ? "grid-cols-3 min-[880px]:grid-cols-4"
                      : "grid-cols-2 min-[720px]:grid-cols-3"
                  )}
                >
                  {displayResults.map((cand, index) => {
                    const f = cand.font;
                    const isSelected = selectedCandidate?.font.id === f.id;
                    const isExact = cand.matchKind === "exact_glyph";
                    const isCloud =
                      f.sourceType === "cloud" ||
                      f.sourceType === "public" ||
                      f.filePath.startsWith("cloud://");
                    const blocked = isPublicDownloadBlocked(f);
                    const faceState = loadedFaces[f.id];
                    const previewFam =
                      faceState?.cssFamily ||
                      `"${f.familyZh || f.familyEn}", "${f.familyEn}", sans-serif`;
                    const inCompare = compareIds.includes(f.id);
                    const isDeepBusy = deepVerifyingIds.has(f.id);
                    const isDownloading = downloadingId === f.id;

                    const scoreCls =
                      cand.score >= 80
                        ? "text-foreground font-semibold"
                        : cand.score >= 65
                          ? "text-foreground/75"
                          : "text-muted-foreground/70";

                    const sampleChars = readySamples.map((s) => s.sample.ch).join("");
                    const displayTitle = f.familyZh?.trim() || f.displayName;
                    const subtitleTooltip = `${displayTitle}${f.subfamily && f.subfamily !== "Regular" ? ` ${f.subfamily}` : ""} · ${t(tierBadgeLabelKey(f.licenseTier))} · ${sourceBadgeLabel(cand.sourceScope)}`;
                    const svgs = cand.overlaySvgs || [];
                    const svgMaxDim = svgs.length <= 1 ? 54 : svgs.length === 2 ? 40 : 30;

                    return (
                      <div
                        key={f.id}
                        onClick={() => setSelectedFontId(f.id)}
                        title={subtitleTooltip}
                        className={cn(
                          "group rounded-xl border px-2.5 py-2 cursor-pointer transition-colors duration-150 flex flex-col gap-1",
                          isSelected
                            ? "border-foreground/45 bg-card/90"
                            : "border-border/45 bg-card/35 hover:bg-card/75 hover:border-border/80"
                        )}
                      >
                        {/* Top Bar: Rank on left; Similarity swaps cleanly to secondary icons on hover (zero overlap on glyph) */}
                        <div className="relative h-5 flex items-center justify-between gap-1 text-[10.5px] leading-none">
                          <span className="font-mono text-muted-foreground/55 tabular-nums">
                            #{index + 1}
                          </span>

                          {/* Resting score */}
                          <div className="flex items-center gap-1 transition-opacity duration-150 group-hover:opacity-0">
                            {!isExact && (
                              <span title={t("imageMatch.kindEstimate")} className="text-muted-foreground/70">
                                <Sparkles className="w-2.5 h-2.5" />
                              </span>
                            )}
                            <span className={cn("font-mono text-[11px] tabular-nums", scoreCls)}>
                              {cand.score.toFixed(1)}%
                            </span>
                          </div>

                          {/* Hovered secondary icon actions in top-right slot */}
                          <div
                            onClick={(e) => e.stopPropagation()}
                            className="absolute right-0 top-0 bottom-0 flex items-center gap-0.5 opacity-0 pointer-events-none group-hover:opacity-100 group-hover:pointer-events-auto transition-opacity duration-150"
                          >
                            <button
                              type="button"
                              onClick={() => onLocateFont(f)}
                              title={t("imageMatch.locate")}
                              className="inline-flex h-5 w-5 items-center justify-center rounded text-muted-foreground hover:bg-muted hover:text-foreground transition-colors"
                            >
                              <Crosshair className="w-3 h-3" />
                            </button>
                            <button
                              type="button"
                              onClick={() => onToggleCompare(f.id)}
                              title={t("imageMatch.compare")}
                              className={cn(
                                "inline-flex h-5 w-5 items-center justify-center rounded transition-colors",
                                inCompare
                                  ? "bg-muted text-foreground"
                                  : "text-muted-foreground hover:bg-muted hover:text-foreground"
                              )}
                            >
                              {inCompare ? (
                                <Check className="w-3 h-3" />
                              ) : (
                                <Columns2 className="w-3 h-3" />
                              )}
                            </button>
                            {!isExact && cand.canDeepVerify && (
                              <button
                                type="button"
                                disabled={matching || isDeepBusy}
                                onClick={() => void handleDeepVerifySingle(f.id)}
                                title={t("imageMatch.verifyOneCloud")}
                                className="inline-flex h-5 w-5 items-center justify-center rounded text-muted-foreground hover:bg-muted hover:text-foreground disabled:opacity-40 transition-colors"
                              >
                                {isDeepBusy ? (
                                  <Loader2 className="w-3 h-3 animate-spin" />
                                ) : (
                                  <CloudDownload className="w-3 h-3" />
                                )}
                              </button>
                            )}
                            {isCloud &&
                              !blocked &&
                              cand.sourceScope !== "cloud_cached" &&
                              f.filePath.startsWith("cloud://") && (
                                <button
                                  type="button"
                                  disabled={isDownloading}
                                  onClick={() => void handleDownloadCloud(cand)}
                                  title={t("imageMatch.download")}
                                  className="inline-flex h-5 w-5 items-center justify-center rounded text-muted-foreground hover:bg-muted hover:text-foreground disabled:opacity-40 transition-colors"
                                >
                                  {isDownloading ? (
                                    <Loader2 className="w-3 h-3 animate-spin" />
                                  ) : (
                                    <CloudDownload className="w-3 h-3" />
                                  )}
                                </button>
                              )}
                          </div>
                        </div>

                        {/* Center Hero: 100% Unobstructed Vector Glyph Preview */}
                        <div className="h-[74px] flex items-center justify-center gap-1.5 px-1 overflow-hidden">
                          {svgs.length > 0 ? (
                            svgs.slice(0, 3).map((g, gi) => {
                              const aspect = g.viewWidth / Math.max(1, g.viewHeight);
                              const w = aspect >= 1 ? svgMaxDim : svgMaxDim * aspect;
                              const h = aspect >= 1 ? svgMaxDim / aspect : svgMaxDim;
                              return (
                                <svg
                                  key={`${g.ch}-${gi}`}
                                  width={w}
                                  height={h}
                                  viewBox={`0 0 ${g.viewWidth} ${g.viewHeight}`}
                                  className="text-foreground/95 shrink-0"
                                >
                                  <path d={g.pathD} fill="currentColor" />
                                </svg>
                              );
                            })
                          ) : (
                            <span
                              className={cn(
                                "leading-none text-foreground/90 select-none truncate",
                                sampleChars.length <= 1
                                  ? "text-[42px]"
                                  : sampleChars.length === 2
                                    ? "text-[30px]"
                                    : "text-[22px]"
                              )}
                              style={{ fontFamily: previewFam }}
                            >
                              {sampleChars || "字"}
                            </span>
                          )}
                        </div>

                        {/* Bottom Bar: Font Name stays visible; quiet Apply pill reveals in right slot on hover */}
                        <div className="h-5 flex items-center justify-between gap-1.5 min-w-0">
                          <span className="text-[11.5px] text-foreground/85 truncate flex-1">
                            {displayTitle}
                          </span>
                          <div
                            onClick={(e) => e.stopPropagation()}
                            className="shrink-0 opacity-0 pointer-events-none group-hover:opacity-100 group-hover:pointer-events-auto transition-opacity duration-150"
                          >
                            {blocked && f.licenseRef?.getUrl ? (
                              <button
                                type="button"
                                onClick={() => openExternalUrl(f.licenseRef!.getUrl).catch(() => {})}
                                title={t("imageMatch.getOfficial")}
                                className="inline-flex h-5 items-center gap-0.5 rounded px-1.5 text-[10.5px] text-muted-foreground hover:bg-muted hover:text-foreground transition-colors"
                              >
                                <ExternalLink className="w-2.5 h-2.5" />
                              </button>
                            ) : !blocked ? (
                              <button
                                type="button"
                                onClick={() => void onApplyFont(f)}
                                title={
                                  targetDisplay.isKnown
                                    ? `${t("imageMatch.apply")} (${targetDisplay.label})`
                                    : t("imageMatch.apply")
                                }
                                className="inline-flex h-5 items-center rounded bg-foreground px-2 text-[10.5px] font-medium text-background hover:bg-foreground/85 transition-colors"
                              >
                                {t("imageMatch.apply")}
                              </button>
                            ) : null}
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}

              {displayResults.length > 0 &&
                resultsViewMode === "list" &&
                displayResults.map((cand, index) => {
                  const f = cand.font;
                  const isSelected = selectedCandidate?.font.id === f.id;
                  const isExact = cand.matchKind === "exact_glyph";
                  const isCloud =
                    f.sourceType === "cloud" ||
                    f.sourceType === "public" ||
                    f.filePath.startsWith("cloud://");
                  const blocked = isPublicDownloadBlocked(f);
                  const faceState = loadedFaces[f.id];
                  const previewFam =
                    faceState?.cssFamily ||
                    `"${f.familyZh || f.familyEn}", "${f.familyEn}", sans-serif`;
                  const inCompare = compareIds.includes(f.id);
                  const isDeepBusy = deepVerifyingIds.has(f.id);
                  const isDownloading = downloadingId === f.id;

                  const scoreCls =
                    cand.score >= 80
                      ? "text-foreground font-semibold"
                      : cand.score >= 65
                        ? "text-foreground/75"
                        : "text-muted-foreground/70";

                  const sampleChars = readySamples.map((s) => s.sample.ch).join(" ");
                  const displayTitle = f.familyZh?.trim() || f.displayName;
                  const subtitleTooltip = `${displayTitle} (${f.familyEn} · ${f.postscriptName}) · ${sourceBadgeLabel(cand.sourceScope)}`;

                  return (
                    <div
                      key={f.id}
                      onClick={() => setSelectedFontId(f.id)}
                      className={cn(
                        "group rounded-xl border px-3 py-2 cursor-pointer transition-colors space-y-1",
                        isSelected
                          ? "border-foreground/45 bg-card/90"
                          : "border-border/50 bg-card/40 hover:bg-card/80 hover:border-border"
                      )}
                    >
                      {/* Row 1: Rank + Font Name + Subtle License Tag + Monochrome Score */}
                      <div className="flex items-center justify-between gap-2 min-w-0">
                        <div className="flex items-center gap-1.5 min-w-0 flex-1" title={subtitleTooltip}>
                          <span className="text-[11px] font-mono text-muted-foreground/65 w-5 shrink-0 tabular-nums">
                            #{index + 1}
                          </span>
                          <span className="text-[13px] font-medium text-foreground truncate">
                            {displayTitle}
                          </span>
                          {f.subfamily && f.subfamily !== "Regular" && (
                            <span className="shrink-0 text-[11px] text-muted-foreground/75">
                              {f.subfamily}
                            </span>
                          )}
                          <span
                            title={t(licenseHintKey(f.licenseTier))}
                            className="shrink-0 rounded border border-border/60 bg-muted/40 px-1.5 py-0.2 text-[10px] text-muted-foreground"
                          >
                            {t(tierBadgeLabelKey(f.licenseTier))}
                          </span>
                          {!isExact && (
                            <span className="shrink-0 inline-flex items-center gap-0.5 rounded bg-muted/60 px-1.5 py-0.2 text-[10px] text-muted-foreground">
                              <Sparkles className="w-2.5 h-2.5" />
                              {t("imageMatch.kindEstimate")}
                            </span>
                          )}
                        </div>

                        <span
                          className={cn(
                            "shrink-0 font-mono text-[12px] tabular-nums",
                            scoreCls
                          )}
                        >
                          {cand.score.toFixed(1)}%
                        </span>
                      </div>

                      {/* Row 2: Clean Specimen Preview + Compact Actions */}
                      <div className="flex items-center justify-between gap-2 min-w-0">
                        <div
                          className="min-w-0 flex-1 truncate text-[22px] leading-tight text-foreground/95 py-0.5"
                          style={{ fontFamily: previewFam }}
                        >
                          <span>{sampleChars}</span>
                          <span className="ml-2 text-[16px] text-muted-foreground/65">
                            山川湖海 0123
                          </span>
                        </div>

                        <div
                          className={cn(
                            "flex items-center gap-1 shrink-0 transition-opacity",
                            isSelected ? "opacity-100" : "opacity-70 group-hover:opacity-100"
                          )}
                          onClick={(e) => e.stopPropagation()}
                        >
                          {!isExact && cand.canDeepVerify && (
                            <Button
                              type="button"
                              size="sm"
                              variant="outline"
                              disabled={matching || isDeepBusy}
                              onClick={() => void handleDeepVerifySingle(f.id)}
                              className="h-6 px-1.5 text-[11px]"
                            >
                              {isDeepBusy ? (
                                <Loader2 className="w-3 h-3 animate-spin" />
                              ) : (
                                <CloudDownload className="w-3 h-3" />
                              )}
                              {t("imageMatch.verifyOneCloud")}
                            </Button>
                          )}

                          {blocked && f.licenseRef?.getUrl && (
                            <Button
                              type="button"
                              size="sm"
                              variant="outline"
                              onClick={() => openExternalUrl(f.licenseRef!.getUrl).catch(() => {})}
                              className="h-6 px-1.5 text-[11px]"
                            >
                              <ExternalLink className="w-3 h-3" />
                              {t("imageMatch.getOfficial")}
                            </Button>
                          )}

                          {isCloud &&
                            !blocked &&
                            cand.sourceScope !== "cloud_cached" &&
                            f.filePath.startsWith("cloud://") && (
                              <Button
                                type="button"
                                size="sm"
                                variant="outline"
                                disabled={isDownloading}
                                onClick={() => void handleDownloadCloud(cand)}
                                className="h-6 px-1.5 text-[11px]"
                              >
                                {isDownloading ? (
                                  <Loader2 className="w-3 h-3 animate-spin" />
                                ) : (
                                  <CloudDownload className="w-3 h-3" />
                                )}
                                {t("imageMatch.download")}
                              </Button>
                            )}

                          <button
                            type="button"
                            onClick={() => onLocateFont(f)}
                            title={t("imageMatch.locate")}
                            className="inline-flex h-6 w-6 items-center justify-center rounded-md text-muted-foreground hover:bg-accent hover:text-foreground transition-colors"
                          >
                            <Crosshair className="w-3.5 h-3.5" />
                          </button>

                          <button
                            type="button"
                            onClick={() => onToggleCompare(f.id)}
                            title={t("imageMatch.compare")}
                            className={cn(
                              "inline-flex h-6 w-6 items-center justify-center rounded-md transition-colors",
                              inCompare
                                ? "bg-primary/15 text-primary"
                                : "text-muted-foreground hover:bg-accent hover:text-foreground"
                            )}
                          >
                            {inCompare ? (
                              <Check className="w-3.5 h-3.5" />
                            ) : (
                              <Columns2 className="w-3.5 h-3.5" />
                            )}
                          </button>

                          {!blocked && (
                            <Button
                              type="button"
                              size="sm"
                              onClick={() => void onApplyFont(f)}
                              className="h-6 px-2 text-[11px]"
                            >
                              {targetDisplay.isKnown && (
                                <TargetAppIcon kind={targetDisplay.kind} />
                              )}
                              {t("imageMatch.apply")}
                            </Button>
                          )}
                        </div>
                      </div>
                    </div>
                  );
                })}
            </div>
          </div>
  );

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="w-[calc(100vw-16px)] sm:w-[calc(100vw-24px)] lg:w-[calc(100vw-32px)] max-w-6xl h-[calc(100vh-16px)] sm:h-[calc(100vh-24px)] lg:h-[88vh] flex flex-col overflow-hidden p-0">
        {/* Minimal Header */}
        <DialogHeader className="px-3.5 sm:px-4 py-2 border-b border-border/70 bg-background shrink-0 flex-row items-center justify-between gap-2 space-y-0">
          <div className="flex items-center gap-2 min-w-0">
            <ScanSearch className="w-4 h-4 text-muted-foreground shrink-0" />
            <DialogTitle className="text-[13.5px] font-medium tracking-tight truncate">
              {isNarrowLayout || showCompactTabs
                ? t("imageMatch.shortTitle")
                : t("imageMatch.title")}
            </DialogTitle>
          </div>

          {showCompactTabs && !isNarrowLayout && renderCompactTabPills(false)}

          <div className="flex items-center gap-1.5 pr-7 shrink-0">
            <input
              ref={fileInputRef}
              type="file"
              accept="image/*"
              className="hidden"
              onChange={(e) => {
                void handleFilePicked(e.target.files?.[0]);
                e.currentTarget.value = "";
              }}
            />
            <Button
              type="button"
              size="sm"
              variant="ghost"
              onClick={() => fileInputRef.current?.click()}
              className="h-7 px-2 sm:px-2.5 text-[12px] text-muted-foreground hover:text-foreground"
            >
              <Upload className="w-3.5 h-3.5" />
              {t("imageMatch.pickImage")}
            </Button>
          </div>
        </DialogHeader>

        {/* Narrow (<640px) Compact Tab Bar */}
        {showCompactTabs && isNarrowLayout && (
          <div className="px-3 py-1.5 border-b border-border/70 bg-background/80 shrink-0">
            {renderCompactTabPills(true)}
          </div>
        )}

        {/* Adaptive Workspace */}
        {!isCompactLayout ? (
          /* Desktop (>=1024px): Classic 2-column Workspace */
          <div className="flex-1 min-h-0 grid grid-cols-12 overflow-hidden">
            <div className="col-span-5 flex flex-col min-h-0 border-r border-border/70 bg-surface/25 overflow-y-auto divide-y divide-border/50">
              {!imageSrc ? (
                renderEmptyDropZone()
              ) : (
                <>
                  {renderCropCanvasSection(false)}
                  <div className="p-3 space-y-2.5">
                    {renderCharCards(false)}
                    {renderScopeAndMatchBar(false)}
                    {renderOcrPanel("desktop")}
                  </div>
                  {renderOverlayInspector("desktop")}
                </>
              )}
            </div>
            {renderResultsColumn("col-span-7")}
          </div>
        ) : !imageSrc ? (
          /* Small Window (<1024px) Empty State: Full-area Drop/Paste Zone */
          <div className="flex-1 min-h-0 flex flex-col bg-surface/25 overflow-hidden">
            {renderEmptyDropZone()}
          </div>
        ) : compactTab === "crop" ? (
          /* Small Window (<1024px) Crop Workspace: Flexible Preview + Side-by-Side Chars/OCR + Sticky Match Footer */
          <div className="flex-1 min-h-0 flex flex-col bg-surface/25 overflow-hidden">
            <div className="flex-1 min-h-0 flex flex-col overflow-y-auto divide-y divide-border/50">
              {renderCropCanvasSection(true)}

              <div
                className={cn(
                  "shrink-0 px-3 py-2.5 flex gap-2.5",
                  isNarrowLayout ? "flex-col" : "flex-row items-stretch"
                )}
              >
                {renderCharCards(true)}
                {renderOcrPanel(isNarrowLayout ? "narrow" : "compact-side")}
              </div>

              {errorMsg && (
                <div className="shrink-0 px-3 py-2">
                  <div className="rounded-lg border border-destructive/30 bg-destructive/10 px-2.5 py-1.5 text-[11.5px] text-destructive flex items-center gap-2">
                    <AlertCircle className="w-3.5 h-3.5 shrink-0" />
                    <span>{errorMsg}</span>
                  </div>
                </div>
              )}
            </div>

            {renderScopeAndMatchBar(true)}
          </div>
        ) : isNarrowLayout ? (
          /* Narrow (<640px, Mini Mode) Results Workspace: Pinned Collapsible Overlay Strip + Full Scrollable Results */
          <div className="flex-1 min-h-0 flex flex-col overflow-hidden">
            {renderOverlayInspector("narrow-strip")}
            {renderResultsColumn("flex-1")}
          </div>
        ) : (
          /* Small Window (640px-1023px, e.g. 760x700) Results Workspace: Left Overlay Diff + Quick Re-Match | Right Results */
          <div
            className={cn(
              "flex-1 min-h-0 grid overflow-hidden",
              selectedCandidate && activeOverlaySample
                ? "grid-cols-[268px_minmax(0,1fr)] md:grid-cols-[288px_minmax(0,1fr)]"
                : "grid-cols-1"
            )}
          >
            {selectedCandidate && activeOverlaySample && (
              <div className="flex flex-col min-h-0 border-r border-border/70 bg-surface/25 overflow-y-auto divide-y divide-border/50">
                {renderOverlayInspector("compact-sidebar")}
                {renderQuickRematchCard()}
              </div>
            )}
            {renderResultsColumn("min-w-0")}
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
};
