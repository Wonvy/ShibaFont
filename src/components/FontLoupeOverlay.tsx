import React from "react";
import type { FontRecord } from "../types";
import { getCachedCssFamily } from "../lib/fontLoader";
import { useI18n } from "../lib/i18n";

interface FontLoupeOverlayProps {
  visible: boolean;
  font: FontRecord | null;
  pointer: { x: number; y: number } | null;
  previewText: string;
  baseSize: number;
  zoom: number;
}

export const FontLoupeOverlay: React.FC<FontLoupeOverlayProps> = ({
  visible,
  font,
  pointer,
  previewText,
  baseSize,
  zoom,
}) => {
  const { locale } = useI18n();

  if (!visible || !font || !pointer) return null;

  const lensW = 340;
  const lensH = 176;
  const vw = typeof window !== "undefined" ? window.innerWidth : 1200;
  const vh = typeof window !== "undefined" ? window.innerHeight : 800;

  let left = pointer.x + 18;
  let top = pointer.y + 18;
  if (left + lensW + 12 > vw) left = Math.max(12, pointer.x - lensW - 18);
  if (top + lensH + 12 > vh) top = Math.max(12, pointer.y - lensH - 18);

  const cssFamily = getCachedCssFamily(font);
  const titleName = locale.startsWith("en")
    ? font.familyEn || font.displayName
    : font.displayName;
  const specimen = previewText.trim() || titleName;
  const zoomedSize = Math.min(128, Math.max(44, Math.round(baseSize * zoom)));

  return (
    <div
      style={{ left, top, width: lensW, height: lensH }}
      className="pointer-events-none fixed z-50 flex flex-col overflow-hidden rounded-xl border border-primary/55 bg-popover/95 shadow-popover-soft backdrop-blur-md"
    >
      {/* Loupe Header */}
      <div className="flex items-center justify-between border-b border-border/80 bg-surface/90 px-2.5 py-1 text-[11px]">
        <span className="truncate font-medium text-foreground">{titleName}</span>
        <span className="ml-2 shrink-0 rounded bg-primary/15 px-1.5 py-px font-mono text-[10px] font-semibold text-primary">
          {zoom}x · {zoomedSize}px
        </span>
      </div>

      {/* Magnified Specimen Canvas with subtle typographic grid */}
      <div
        className="relative flex flex-1 items-center justify-center overflow-hidden px-3"
        style={{
          backgroundImage:
            "linear-gradient(to right, hsl(var(--border) / 0.35) 1px, transparent 1px), linear-gradient(to bottom, hsl(var(--border) / 0.35) 1px, transparent 1px)",
          backgroundSize: "16px 16px",
        }}
      >
        {/* Baseline / Center Crosshair */}
        <div className="pointer-events-none absolute inset-x-0 top-1/2 h-px bg-primary/25" />
        <div className="pointer-events-none absolute inset-y-0 left-1/2 w-px bg-primary/20" />

        <div
          className="relative whitespace-nowrap text-foreground leading-none"
          style={{
            fontFamily: cssFamily,
            fontSize: `${zoomedSize}px`,
            fontStyle: font.isItalic ? "italic" : "normal",
          }}
        >
          {specimen.slice(0, 12)}
        </div>
      </div>
    </div>
  );
};
