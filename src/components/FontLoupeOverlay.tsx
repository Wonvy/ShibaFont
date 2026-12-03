import React from "react";
import type { FontRecord } from "../types";
import { getCachedFontFaceState, isCloudPreviewUnloaded } from "../lib/fontLoader";
import { useI18n } from "../lib/i18n";

export interface LoupePointer {
  x: number;
  y: number;
  relX?: number;
  relY?: number;
  specimenWidth?: number;
  specimenHeight?: number;
}

interface FontLoupeOverlayProps {
  visible: boolean;
  font: FontRecord | null;
  pointer: LoupePointer | null;
  previewText: string;
  baseSize: number;
  zoom: number;
}

/**
 * Circular optical stroke magnifier centered on the pointer, zooming the exact
 * specimen glyph strokes under the cursor with micro-grid reference lines.
 */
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

  const diameter = 224;
  const radius = diameter / 2;
  const vw = typeof window !== "undefined" ? window.innerWidth : 1200;
  const vh = typeof window !== "undefined" ? window.innerHeight : 800;

  const left = Math.max(8, Math.min(vw - diameter - 8, pointer.x - radius));
  const top = Math.max(8, Math.min(vh - diameter - 8, pointer.y - radius));

  const faceState = getCachedFontFaceState(font);
  const cssFamily = faceState.cssFamily;
  const cloudUnloaded = isCloudPreviewUnloaded(font, faceState.status);
  const titleName = locale.startsWith("en")
    ? font.familyEn || font.displayName
    : font.displayName;
  const specimen = previewText.trim() || titleName;

  const hasSpecimenCoords =
    pointer.relX !== undefined &&
    pointer.relY !== undefined &&
    (pointer.specimenWidth ?? 0) > 0 &&
    (pointer.specimenHeight ?? 0) > 0;

  const specW = pointer.specimenWidth || 320;
  const specH = pointer.specimenHeight || baseSize * 1.4;
  const relX = hasSpecimenCoords
    ? Math.max(0, Math.min(specW, pointer.relX!))
    : Math.min(specW * 0.25, 64);
  const relY = hasSpecimenCoords
    ? Math.max(0, Math.min(specH, pointer.relY!))
    : specH * 0.5;

  const magnifiedFontPx = Math.round(baseSize * zoom);
  const scaledLeft = radius - relX * zoom;
  const scaledTop = radius - relY * zoom;

  return (
    <div
      style={{ left, top, width: diameter, height: diameter }}
      className="pointer-events-none fixed z-50 overflow-hidden rounded-full border-2 border-primary/85 bg-popover/95 ring-4 ring-background/70 shadow-2xl backdrop-blur-md"
    >
      {/* Fine optical grid */}
      <div
        className="absolute inset-0"
        style={{
          backgroundImage:
            "linear-gradient(to right, hsl(var(--border) / 0.35) 1px, transparent 1px), linear-gradient(to bottom, hsl(var(--border) / 0.35) 1px, transparent 1px)",
          backgroundSize: "14px 14px",
        }}
      />

      {/* Optical crosshair */}
      <div className="absolute inset-x-0 top-1/2 h-px bg-primary/30" />
      <div className="absolute inset-y-0 left-1/2 w-px bg-primary/30" />

      {/* Magnified strokes anchored directly at pointer offset */}
      <div
        className={`absolute whitespace-nowrap leading-snug py-1 select-none ${
          cloudUnloaded ? "text-muted-foreground/45" : "text-foreground"
        }`}
        style={{
          left: `${scaledLeft}px`,
          top: `${scaledTop}px`,
          fontFamily: cssFamily,
          fontSize: `${magnifiedFontPx}px`,
          fontStyle: font.isItalic ? "italic" : "normal",
        }}
      >
        {specimen}
      </div>

      {/* Subtle glass inner rim highlight */}
      <div className="pointer-events-none absolute inset-0 rounded-full shadow-[inset_0_0_24px_rgba(0,0,0,0.22)]" />

      {/* Compact optical magnification badge */}
      <div className="absolute bottom-2.5 left-1/2 -translate-x-1/2 flex max-w-[170px] items-center gap-1.5 rounded-full border border-border/80 bg-surface/95 px-2.5 py-0.5 text-[10px] shadow-sm">
        <span className="font-mono font-semibold text-primary shrink-0">{zoom}x</span>
        <span className="truncate text-foreground/85">{titleName}</span>
      </div>
    </div>
  );
};
