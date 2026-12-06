import React from "react";
import { Radar } from "lucide-react";
import { cn } from "../lib/utils";
import photoshopSvg from "../assets/app-icons/photoshop.svg";
import illustratorSvg from "../assets/app-icons/illustrator.svg";
import indesignSvg from "../assets/app-icons/indesign.svg";
import aftereffectsSvg from "../assets/app-icons/aftereffects.svg";
import xdSvg from "../assets/app-icons/xd.svg";
import figmaSvg from "../assets/app-icons/figma.svg";
import sketchSvg from "../assets/app-icons/sketch.svg";
import jianyingSvg from "../assets/app-icons/jianying.svg";
import powerpointSvg from "../assets/app-icons/powerpoint.svg";
import wordSvg from "../assets/app-icons/word.svg";
import c4dSvg from "../assets/app-icons/c4d.svg";

const PRESET_SVG_URLS: Record<string, string> = {
  photoshop: photoshopSvg,
  illustrator: illustratorSvg,
  indesign: indesignSvg,
  aftereffects: aftereffectsSvg,
  xd: xdSvg,
  figma: figmaSvg,
  sketch: sketchSvg,
  jianying: jianyingSvg,
  powerpoint: powerpointSvg,
  word: wordSvg,
  c4d: c4dSvg,
};

/**
 * Preset official & vector SVG icons for target creative/office apps
 * and design document formats (bundled locally for offline crisp rendering).
 */
export const TargetAppIcon: React.FC<{ kind: string; className?: string }> = ({
  kind,
  className,
}) => {
  const k = kind.toLowerCase();
  const presetUrl = PRESET_SVG_URLS[k];
  if (presetUrl) {
    return (
      <img
        src={presetUrl}
        alt=""
        aria-hidden="true"
        draggable={false}
        className={cn(
          "inline-block h-4 w-4 shrink-0 rounded-[3px] object-contain select-none",
          className
        )}
      />
    );
  }

  const baseCls = cn("inline-block h-4 w-4 shrink-0 select-none", className);

  switch (k) {
    case "shibadesign":
      return (
        <svg viewBox="0 0 24 24" className={baseCls} aria-hidden="true">
          <rect x="1" y="1" width="22" height="22" rx="5" fill="#18181B" stroke="#F59E0B" strokeOpacity="0.8" strokeWidth="1.3" />
          <path d="M7.5 16.5 12 6.2l4.5 10.3h-2.4l-.9-2.2H10.8l-.9 2.2H7.5Zm4.5-6.6-1.1 2.7h2.2L12 9.9Z" fill="#FBBF24" />
          <circle cx="12" cy="18.2" r="1.2" fill="#FDE68A" />
        </svg>
      );

    case "premiere":
      return (
        <svg viewBox="0 0 24 24" className={baseCls} aria-hidden="true">
          <rect x="1" y="1" width="22" height="22" rx="5" fill="#00005B" stroke="#9999FF" strokeOpacity="0.65" strokeWidth="1.4" />
          <text
            x="12"
            y="15.8"
            textAnchor="middle"
            fill="#9999FF"
            fontSize="11"
            fontWeight="700"
            fontFamily="system-ui, -apple-system, 'Segoe UI', sans-serif"
            letterSpacing="-0.5"
          >
            Pr
          </text>
        </svg>
      );

    case "coreldraw":
      // Iconic CorelDRAW green hot-air balloon
      return (
        <svg viewBox="0 0 24 24" className={baseCls} aria-hidden="true">
          <rect x="1" y="1" width="22" height="22" rx="5" fill="#0F2C0B" stroke="#43B02A" strokeOpacity="0.65" strokeWidth="1.2" />
          <path
            d="M12 4.2c-3.3 0-5.6 2.3-5.6 5.4 0 2.9 2.2 5.4 4.1 7.2h3c1.9-1.8 4.1-4.3 4.1-7.2 0-3.1-2.3-5.4-5.6-5.4Z"
            fill="#43B02A"
          />
          <path
            d="M12 4.2c-1.5 0-2.5 2.3-2.5 5.4 0 2.7.9 5.2 1.8 7.2h1.4c.9-2 1.8-4.5 1.8-7.2 0-3.1-1-5.4-2.5-5.4Z"
            fill="#7BE65E"
          />
          <rect x="10.4" y="17.8" width="3.2" height="2" rx="0.5" fill="#A7F38E" />
        </svg>
      );

    case "affinity":
      // Iconic Affinity geometric prism A-triangle
      return (
        <svg viewBox="0 0 24 24" className={baseCls} aria-hidden="true">
          <rect x="1" y="1" width="22" height="22" rx="5" fill="#0B2239" stroke="#38BDF8" strokeOpacity="0.6" strokeWidth="1.2" />
          <path d="M12 4.5 4.8 17.8h4.1l3.1-5.8 3.1 5.8h4.1L12 4.5Z" fill="#38BDF8" />
          <path d="M12 4.5 8.9 10.2l4.4 7.6h5.9L12 4.5Z" fill="#0EA5E9" fillOpacity="0.85" />
          <path d="M9.6 14.8h5.6l1.1 2H8.5l1.1-2Z" fill="#E0F2FE" />
        </svg>
      );

    case "wps":
      // WPS stylized ribbon W
      return (
        <svg viewBox="0 0 24 24" className={baseCls} aria-hidden="true">
          <rect x="1" y="1" width="22" height="22" rx="5" fill="#E32929" />
          <path
            d="M5.2 7.5 8.4 16.5 12 10.6 15.6 16.5 18.8 7.5"
            fill="none"
            stroke="#FFFFFF"
            strokeWidth="2.1"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
      );

    case "keynote":
      // Keynote presentation podium / lectern
      return (
        <svg viewBox="0 0 24 24" className={baseCls} aria-hidden="true">
          <rect x="1" y="1" width="22" height="22" rx="5" fill="#0284C7" />
          <polygon points="6.2,10.2 17.8,10.2 16.4,5.8 7.6,5.8" fill="#FFFFFF" />
          <rect x="11" y="10.2" width="2" height="6.8" fill="#E0F2FE" />
          <rect x="7.8" y="17" width="8.4" height="1.8" rx="0.9" fill="#FFFFFF" />
        </svg>
      );

    case "pdf":
      return (
        <svg viewBox="0 0 24 24" className={baseCls} aria-hidden="true">
          <path d="M5 2.5h9l5 5v14a1.5 1.5 0 0 1-1.5 1.5h-12A1.5 1.5 0 0 1 4 21.5V4A1.5 1.5 0 0 1 5.5 2.5Z" fill="#DC2626" />
          <path d="M14 2.5v4a1 1 0 0 0 1 1h4" fill="#FCA5A5" />
          <text
            x="11.5"
            y="17.5"
            textAnchor="middle"
            fill="#FFFFFF"
            fontSize="7.2"
            fontWeight="700"
            fontFamily="system-ui, -apple-system, 'Segoe UI', sans-serif"
          >
            PDF
          </text>
        </svg>
      );

    case "svg":
      return (
        <svg viewBox="0 0 24 24" className={baseCls} aria-hidden="true">
          <rect x="1" y="1" width="22" height="22" rx="5" fill="#D97706" />
          <path d="M6.5 17C8 9.5 16 14.5 17.5 7" fill="none" stroke="#FFFFFF" strokeWidth="1.9" strokeLinecap="round" />
          <circle cx="6.5" cy="17" r="2" fill="#FEF3C7" />
          <circle cx="17.5" cy="7" r="2" fill="#FEF3C7" />
          <rect x="10.5" y="10.5" width="3" height="3" rx="0.6" fill="#FFFFFF" />
        </svg>
      );

    case "web":
      return (
        <svg viewBox="0 0 24 24" className={baseCls} aria-hidden="true">
          <rect x="1" y="1" width="22" height="22" rx="5" fill="#2563EB" />
          <path
            d="M8.5 8.5 5 12l3.5 3.5M15.5 8.5 19 12l-3.5 3.5M13.2 7.5 10.8 16.5"
            fill="none"
            stroke="#FFFFFF"
            strokeWidth="1.8"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
      );

    default:
      return (
        <span
          className={cn(
            "inline-flex h-4 w-4 shrink-0 items-center justify-center rounded-[4px] border border-border bg-surface text-muted-foreground",
            className
          )}
        >
          <Radar className="h-2.5 w-2.5" />
        </span>
      );
  }
};
