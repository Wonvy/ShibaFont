import React, { useEffect, useRef, useState } from "react";
import { Check } from "lucide-react";
import type { TargetAppInfo } from "../types";
import { useI18n } from "../lib/i18n";
import { cn } from "../lib/utils";
import { TargetAppIcon } from "./TargetAppIcons";

export { TargetAppIcon };

export const DIRECT_BRIDGE_APPS = new Set([
  "shibadesign",
  "photoshop",
  "illustrator",
  "indesign",
  "coreldraw",
  "aftereffects",
  "powerpoint",
  "wps",
  "word",
]);

export const TARGET_APP_LABELS: Record<string, string> = {
  shibadesign: "ShibaDesign",
  photoshop: "Photoshop",
  illustrator: "Illustrator",
  indesign: "InDesign",
  coreldraw: "CorelDRAW",
  affinity: "Affinity",
  figma: "Figma",
  sketch: "Sketch",
  aftereffects: "After Effects",
  premiere: "Premiere Pro",
  jianying: "剪映 / CapCut",
  c4d: "Cinema 4D / Blender",
  powerpoint: "PowerPoint",
  wps: "WPS 演示",
  word: "Word / WPS 文字",
  keynote: "Keynote",
};

export function resolveTargetAppDisplay(
  targetApp?: TargetAppInfo | null,
  targetMode?: string
): { kind: string; isKnown: boolean; label: string } {
  const kind =
    !targetMode || targetMode === "auto"
      ? targetApp?.appKind || "unknown"
      : targetMode;
  const isKnown = Boolean(kind && kind !== "unknown");
  const label = isKnown
    ? TARGET_APP_LABELS[kind] || targetApp?.displayLabel || kind
    : "";
  return { kind, isKnown, label };
}

export function inferAppKindFromFileName(fileName: string): string {
  const lower = fileName.trim().toLowerCase();
  const dotIdx = lower.lastIndexOf(".");
  if (dotIdx < 0) return "unknown";
  const ext = lower.slice(dotIdx + 1);
  switch (ext) {
    case "shiba":
      return "shibadesign";
    case "psd":
    case "psb":
      return "photoshop";
    case "ai":
    case "eps":
      return "illustrator";
    case "indd":
    case "idml":
      return "indesign";
    case "cdr":
      return "coreldraw";
    case "pptx":
    case "potx":
    case "ppsx":
      return "powerpoint";
    case "docx":
    case "dotx":
      return "word";
    case "sketch":
      return "sketch";
    case "xd":
      return "xd";
    case "pdf":
      return "pdf";
    case "svg":
      return "svg";
    case "html":
    case "htm":
    case "css":
      return "web";
    default:
      return "unknown";
  }
}

export interface TargetAppOption {
  value: string;
  name: string;
  group?: "design" | "motion" | "office";
  mode?: "direct" | "activate";
}

export function getTargetAppOptions(t: (key: string) => string): TargetAppOption[] {
  return [
    { value: "auto", name: t("toolbar.targetAuto") },
    { value: "shibadesign", name: "ShibaDesign", group: "design", mode: "direct" },
    { value: "photoshop", name: "Photoshop", group: "design", mode: "direct" },
    { value: "illustrator", name: "Illustrator", group: "design", mode: "direct" },
    { value: "indesign", name: "InDesign", group: "design", mode: "direct" },
    { value: "coreldraw", name: "CorelDRAW", group: "design", mode: "direct" },
    { value: "affinity", name: "Affinity", group: "design", mode: "activate" },
    { value: "figma", name: "Figma", group: "design", mode: "activate" },
    { value: "sketch", name: "Sketch", group: "design", mode: "activate" },
    { value: "aftereffects", name: "After Effects", group: "motion", mode: "direct" },
    { value: "premiere", name: "Premiere Pro", group: "motion", mode: "activate" },
    { value: "jianying", name: "剪映 / CapCut", group: "motion", mode: "activate" },
    { value: "c4d", name: "Cinema 4D / Blender", group: "motion", mode: "activate" },
    { value: "powerpoint", name: "PowerPoint", group: "office", mode: "direct" },
    { value: "wps", name: "WPS 演示", group: "office", mode: "direct" },
    { value: "word", name: "Word / WPS 文字", group: "office", mode: "direct" },
  ];
}

export const TargetAppOptionsList: React.FC<{
  targetApp: TargetAppInfo;
  targetMode: string;
  onSelect: (mode: string) => void;
}> = ({ targetApp, targetMode, onSelect }) => {
  const { t } = useI18n();
  const targetOptions = getTargetAppOptions(t);

  return (
    <>
      {targetOptions.map((opt, idx) => {
        const isAuto = opt.value === "auto";
        const selected = targetMode === opt.value;
        const iconKind = isAuto ? targetApp.appKind : opt.value;
        const prevGroup = idx > 0 ? targetOptions[idx - 1].group : undefined;
        const showGroupHeader = Boolean(opt.group && opt.group !== prevGroup);
        const groupLabel =
          opt.group === "design"
            ? t("toolbar.groupDesign")
            : opt.group === "motion"
              ? t("toolbar.groupMotion")
              : opt.group === "office"
                ? t("toolbar.groupOffice")
                : "";
        return (
          <React.Fragment key={opt.value}>
            {showGroupHeader && (
              <div className="mt-2 px-2 py-0.5 text-[11.5px] font-medium uppercase tracking-wider text-muted-foreground/75">
                {groupLabel}
              </div>
            )}
            <button
              type="button"
              onClick={() => onSelect(opt.value)}
              className={cn(
                "flex w-full items-center justify-between gap-2 rounded-md px-2 py-1.5 text-left text-xs transition-colors",
                selected
                  ? "bg-primary/15 text-foreground font-medium"
                  : "text-popover-foreground hover:bg-accent"
              )}
            >
              <div className="flex items-center gap-2 min-w-0">
                <TargetAppIcon kind={iconKind} />
                <div className="min-w-0">
                  <div className="truncate">{opt.name}</div>
                  {isAuto && targetApp.appKind !== "unknown" && (
                    <div className="truncate text-[11.5px] text-emerald-600 dark:text-emerald-400">
                      {targetApp.displayLabel}
                    </div>
                  )}
                </div>
              </div>
              <div className="flex items-center gap-1.5 shrink-0">
                {opt.mode && (
                  <span
                    className={cn(
                      "rounded px-1 py-px text-[11.5px]",
                      opt.mode === "direct"
                        ? "bg-emerald-500/15 text-emerald-700 dark:text-emerald-400"
                        : "bg-muted text-muted-foreground"
                    )}
                  >
                    {opt.mode === "direct"
                      ? t("toolbar.modeDirect")
                      : t("toolbar.modeActivate")}
                  </span>
                )}
                {selected && (
                  <Check className="h-3.5 w-3.5 shrink-0 text-primary" />
                )}
              </div>
            </button>
          </React.Fragment>
        );
      })}
    </>
  );
};

interface TargetAppSelectorProps {
  targetApp: TargetAppInfo;
  targetMode: string;
  onTargetModeChange: (mode: string) => void;
  miniMode?: boolean;
}

export const TargetAppSelector: React.FC<TargetAppSelectorProps> = ({
  targetApp,
  targetMode,
  onTargetModeChange,
  miniMode = false,
}) => {
  const { t } = useI18n();
  const [menuOpen, setMenuOpen] = useState(false);
  const menuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!menuOpen) return;
    const onDown = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        setMenuOpen(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setMenuOpen(false);
    };
    window.addEventListener("mousedown", onDown);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("mousedown", onDown);
      window.removeEventListener("keydown", onKey);
    };
  }, [menuOpen]);

  const lockPrefix = t("toolbar.targetLockPrefix");
  const targetOptions = getTargetAppOptions(t);

  const activeTargetLabel =
    targetMode === "auto"
      ? targetApp.appKind !== "unknown"
        ? targetApp.displayLabel
        : t("toolbar.targetShortUnknown")
      : targetOptions.find((o) => o.value === targetMode)?.name || targetMode;

  const targetTriggerLabel =
    targetMode === "auto" ? activeTargetLabel : `${lockPrefix}: ${activeTargetLabel}`;

  const effectiveAppKind =
    targetMode === "auto" ? targetApp.appKind : targetMode;

  const isTargetReady =
    targetMode !== "auto" || (targetApp.appKind !== "unknown" && !!targetApp.processName);

  return (
    <div ref={menuRef} className="relative">
      <button
        type="button"
        data-target-dropdown-trigger
        onClick={() => setMenuOpen((v) => !v)}
        aria-label={targetTriggerLabel}
        title={`${targetTriggerLabel}\n${
          targetApp.windowTitle
            ? t("toolbar.targetTooltipWindow", { title: targetApp.windowTitle })
            : t("toolbar.targetTooltipDefault")
        }`}
        className={cn(
          "flex h-6 shrink-0 items-center justify-center gap-1.5 rounded-md px-1.5 transition-colors hover:bg-accent",
          menuOpen && "bg-card shadow-card-rest",
          isTargetReady
            ? "text-foreground"
            : "text-muted-foreground hover:text-foreground"
        )}
      >
        <div className="relative flex items-center shrink-0">
          <TargetAppIcon kind={effectiveAppKind} />
          {isTargetReady && (
            <span className="absolute -right-0.5 -top-0.5 h-2 w-2 rounded-full bg-emerald-500 ring-2 ring-surface" />
          )}
        </div>
        {!miniMode && isTargetReady && (
          <span className="hidden xl:inline max-w-[92px] truncate text-[11.5px] font-medium text-foreground/85">
            {activeTargetLabel}
          </span>
        )}
      </button>

      {menuOpen && (
        <div
          data-target-dropdown-menu
          className={cn(
            "absolute top-[calc(100%+8px)] z-50 w-[272px] max-w-[calc(100vw-16px)] max-h-80 overflow-y-auto rounded-xl border border-border/65 bg-popover/95 p-1.5 shadow-popover-soft backdrop-blur-md",
            miniMode ? "-right-20" : "right-0"
          )}
        >
          <TargetAppOptionsList
            targetApp={targetApp}
            targetMode={targetMode}
            onSelect={(mode) => {
              onTargetModeChange(mode);
              setMenuOpen(false);
            }}
          />
        </div>
      )}
    </div>
  );
};
