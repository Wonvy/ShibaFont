import React from "react";
import { Filter, RotateCcw, ShieldCheck } from "lucide-react";
import {
  hasActiveAutoFilters,
  type AutoFilterState,
  type FilterFacets,
  type FormatFilter,
  type ScriptCategory,
  type StyleCategory,
  type WeightBucket,
} from "../lib/fontClassifier";
import { useI18n } from "../lib/i18n";
import { cn } from "../lib/utils";

interface FontFilterBarProps {
  filters: AutoFilterState;
  facets: FilterFacets;
  onChange: (next: AutoFilterState) => void;
  onReset: () => void;
}

export const FontFilterBar: React.FC<FontFilterBarProps> = ({
  filters,
  facets,
  onChange,
  onReset,
}) => {
  const { t } = useI18n();
  const active = hasActiveAutoFilters(filters);

  const scriptChips: Array<{ id: ScriptCategory; label: string; count: number }> = [
    { id: "all", label: t("filter.all"), count: facets.total },
    { id: "cjk", label: t("filter.scriptCjk"), count: facets.scripts.cjk },
    { id: "latin", label: t("filter.scriptLatin"), count: facets.scripts.latin },
    { id: "symbol", label: t("filter.scriptSymbol"), count: facets.scripts.symbol },
  ];

  const styleChips: Array<{ id: StyleCategory; label: string; count: number }> = [
    { id: "sans", label: t("filter.styleSans"), count: facets.styles.sans },
    { id: "serif", label: t("filter.styleSerif"), count: facets.styles.serif },
    { id: "script", label: t("filter.styleScript"), count: facets.styles.script },
    { id: "mono", label: t("filter.styleMono"), count: facets.styles.mono },
    { id: "display", label: t("filter.styleDisplay"), count: facets.styles.display },
  ];

  const weightChips: Array<{ id: WeightBucket; label: string; count: number }> = [
    { id: "light", label: t("filter.weightLight"), count: facets.weights.light },
    { id: "regular", label: t("filter.weightRegular"), count: facets.weights.regular },
    { id: "medium", label: t("filter.weightMedium"), count: facets.weights.medium },
    { id: "bold", label: t("filter.weightBold"), count: facets.weights.bold },
  ];

  const formatChips: Array<{ id: FormatFilter; label: string; count: number }> = [
    { id: "ttf", label: "TTF", count: facets.formats.ttf },
    { id: "otf", label: "OTF", count: facets.formats.otf },
    { id: "ttc", label: "TTC", count: facets.formats.ttc },
    { id: "woff2", label: "WOFF2", count: facets.formats.woff2 },
  ];

  return (
    <div className="shrink-0 border-b border-border bg-surface/25 px-3 py-1.5 flex items-center gap-2 overflow-x-auto no-scrollbar text-[11px] select-none">
      <span className="inline-flex items-center gap-1 shrink-0 text-muted-foreground font-medium">
        <Filter className="h-3 w-3 text-primary" />
        <span>{t("filter.title")}</span>
      </span>

      {/* Script group */}
      <div className="flex items-center gap-1 shrink-0">
        {scriptChips.map((chip) => {
          const isOn = filters.script === chip.id;
          return (
            <button
              key={chip.id}
              type="button"
              onClick={() => onChange({ ...filters, script: chip.id })}
              className={cn(
                "inline-flex items-center gap-1 rounded px-1.5 py-0.5 border transition-colors",
                isOn
                  ? "border-primary/50 bg-primary/15 text-foreground font-medium"
                  : "border-transparent bg-card/70 text-muted-foreground hover:border-border hover:text-foreground"
              )}
            >
              <span>{chip.label}</span>
              <span className="font-mono text-[10px] opacity-70">{chip.count}</span>
            </button>
          );
        })}
      </div>

      <span className="h-3 w-px bg-border shrink-0" />

      {/* Style group */}
      <div className="flex items-center gap-1 shrink-0">
        {styleChips.map((chip) => {
          if (chip.count === 0 && filters.style !== chip.id) return null;
          const isOn = filters.style === chip.id;
          return (
            <button
              key={chip.id}
              type="button"
              onClick={() =>
                onChange({ ...filters, style: isOn ? "all" : chip.id })
              }
              className={cn(
                "inline-flex items-center gap-1 rounded px-1.5 py-0.5 border transition-colors",
                isOn
                  ? "border-primary/50 bg-primary/15 text-foreground font-medium"
                  : "border-transparent bg-card/70 text-muted-foreground hover:border-border hover:text-foreground"
              )}
            >
              <span>{chip.label}</span>
              <span className="font-mono text-[10px] opacity-70">{chip.count}</span>
            </button>
          );
        })}
      </div>

      <span className="h-3 w-px bg-border shrink-0" />

      {/* Weight group */}
      <div className="flex items-center gap-1 shrink-0">
        {weightChips.map((chip) => {
          if (chip.count === 0 && filters.weight !== chip.id) return null;
          const isOn = filters.weight === chip.id;
          return (
            <button
              key={chip.id}
              type="button"
              onClick={() =>
                onChange({ ...filters, weight: isOn ? "all" : chip.id })
              }
              className={cn(
                "inline-flex items-center gap-1 rounded px-1.5 py-0.5 border transition-colors",
                isOn
                  ? "border-primary/50 bg-primary/15 text-foreground font-medium"
                  : "border-transparent bg-card/70 text-muted-foreground hover:border-border hover:text-foreground"
              )}
            >
              <span>{chip.label}</span>
              <span className="font-mono text-[10px] opacity-70">{chip.count}</span>
            </button>
          );
        })}
        {facets.italicCount > 0 && (
          <button
            type="button"
            onClick={() => onChange({ ...filters, italicOnly: !filters.italicOnly })}
            className={cn(
              "inline-flex items-center gap-1 rounded px-1.5 py-0.5 border transition-colors",
              filters.italicOnly
                ? "border-primary/50 bg-primary/15 text-foreground font-medium"
                : "border-transparent bg-card/70 text-muted-foreground hover:border-border hover:text-foreground"
            )}
          >
            <span>{t("filter.italic")}</span>
            <span className="font-mono text-[10px] opacity-70">
              {facets.italicCount}
            </span>
          </button>
        )}
        {(facets.variableCount > 0 || filters.variableOnly) && (
          <button
            type="button"
            onClick={() => onChange({ ...filters, variableOnly: !filters.variableOnly })}
            className={cn(
              "inline-flex items-center gap-1 rounded px-1.5 py-0.5 border transition-colors",
              filters.variableOnly
                ? "border-primary/50 bg-primary/15 text-foreground font-medium"
                : "border-transparent bg-card/70 text-muted-foreground hover:border-border hover:text-foreground"
            )}
          >
            <span>{t("filter.variable")}</span>
            <span className="font-mono text-[10px] opacity-70">
              {facets.variableCount}
            </span>
          </button>
        )}
        {(facets.freeCommercialCount > 0 || filters.freeCommercialOnly) && (
          <button
            type="button"
            onClick={() =>
              onChange({ ...filters, freeCommercialOnly: !filters.freeCommercialOnly })
            }
            className={cn(
              "inline-flex items-center gap-1 rounded px-1.5 py-0.5 border transition-colors",
              filters.freeCommercialOnly
                ? "border-emerald-500/50 bg-emerald-500/15 text-emerald-400 font-medium"
                : "border-transparent bg-card/70 text-muted-foreground hover:border-border hover:text-foreground"
            )}
          >
            <ShieldCheck className="h-3 w-3 text-emerald-500" />
            <span>{t("filter.freeCommercial")}</span>
            <span className="font-mono text-[10px] opacity-70">
              {facets.freeCommercialCount}
            </span>
          </button>
        )}
      </div>

      <span className="h-3 w-px bg-border shrink-0" />

      {/* Format group */}
      <div className="flex items-center gap-1 shrink-0">
        {formatChips.map((chip) => {
          if (chip.count === 0 && filters.format !== chip.id) return null;
          const isOn = filters.format === chip.id;
          return (
            <button
              key={chip.id}
              type="button"
              onClick={() =>
                onChange({ ...filters, format: isOn ? "all" : chip.id })
              }
              className={cn(
                "inline-flex items-center gap-1 rounded px-1.5 py-0.5 border transition-colors",
                isOn
                  ? "border-primary/50 bg-primary/15 text-foreground font-medium"
                  : "border-transparent bg-card/70 text-muted-foreground hover:border-border hover:text-foreground"
              )}
            >
              <span>{chip.label}</span>
              <span className="font-mono text-[10px] opacity-70">{chip.count}</span>
            </button>
          );
        })}
      </div>

      {active && (
        <button
          type="button"
          onClick={onReset}
          className="ml-auto inline-flex items-center gap-1 shrink-0 rounded border border-border bg-card px-2 py-0.5 text-muted-foreground hover:text-foreground"
        >
          <RotateCcw className="h-2.5 w-2.5" />
          <span>{t("filter.reset")}</span>
        </button>
      )}
    </div>
  );
};
