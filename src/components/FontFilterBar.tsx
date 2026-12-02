import React, { useEffect, useRef, useState } from "react";
import { Check, ChevronDown, Filter, RotateCcw } from "lucide-react";
import {
  hasActiveAutoFilters,
  type AutoFilterState,
  type BrandCategory,
  type FilterFacets,
  type FormatFilter,
  type LicenseFilter,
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

interface DropdownOption {
  value: string;
  label: string;
  count: number;
}

interface FilterDropdownProps {
  label: string;
  activeLabel?: string;
  value: string;
  isActive: boolean;
  options: DropdownOption[];
  onSelect: (value: string) => void;
}

const FilterDropdown: React.FC<FilterDropdownProps> = ({
  label,
  activeLabel,
  value,
  isActive,
  options,
  onSelect,
}) => {
  const [open, setOpen] = useState(false);
  const boxRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (boxRef.current && !boxRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    window.addEventListener("mousedown", onDown);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("mousedown", onDown);
      window.removeEventListener("keydown", onKey);
    };
  }, [open]);

  return (
    <div ref={boxRef} className="relative shrink-0">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        className={cn(
          "inline-flex h-6 items-center gap-1 rounded-md border px-2 text-[11px] transition-colors",
          isActive
            ? "border-foreground/25 bg-accent text-foreground font-medium"
            : "border-border/80 bg-card/70 text-muted-foreground hover:border-foreground/20 hover:text-foreground"
        )}
      >
        <span>{isActive && activeLabel ? activeLabel : label}</span>
        <ChevronDown
          className={cn(
            "h-3 w-3 opacity-60 transition-transform duration-150",
            open && "rotate-180 opacity-100"
          )}
        />
      </button>

      {open && (
        <div className="absolute left-0 top-[calc(100%+4px)] z-50 min-w-[164px] max-h-72 overflow-y-auto rounded-lg border border-border bg-popover/95 p-1 shadow-popover-soft backdrop-blur-md">
          {options.map((opt) => {
            const selected = opt.value === value;
            return (
              <button
                key={opt.value}
                type="button"
                onClick={() => {
                  onSelect(opt.value);
                  setOpen(false);
                }}
                className={cn(
                  "flex w-full items-center justify-between gap-3 rounded-md px-2 py-1 text-left text-[11.5px] transition-colors",
                  selected
                    ? "bg-accent text-foreground font-medium"
                    : "text-popover-foreground hover:bg-accent/60"
                )}
              >
                <span className="truncate">{opt.label}</span>
                <span className="flex items-center gap-1.5 shrink-0">
                  <span className="font-mono text-[10px] text-muted-foreground tabular-nums">
                    {opt.count}
                  </span>
                  {selected && <Check className="h-3 w-3 text-foreground" />}
                </span>
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
};

export const FontFilterBar: React.FC<FontFilterBarProps> = ({
  filters,
  facets,
  onChange,
  onReset,
}) => {
  const { t } = useI18n();
  const active = hasActiveAutoFilters(filters);

  const scriptOptions: DropdownOption[] = [
    { value: "all", label: t("filter.all"), count: facets.total },
    { value: "cjk", label: t("filter.scriptCjk"), count: facets.scripts.cjk },
    { value: "latin", label: t("filter.scriptLatin"), count: facets.scripts.latin },
    { value: "symbol", label: t("filter.scriptSymbol"), count: facets.scripts.symbol },
  ];

  const styleOptions: DropdownOption[] = [
    { value: "all", label: t("filter.all"), count: facets.total },
    { value: "sans", label: t("filter.styleSans"), count: facets.styles.sans },
    { value: "serif", label: t("filter.styleSerif"), count: facets.styles.serif },
    { value: "script", label: t("filter.styleScript"), count: facets.styles.script },
    { value: "mono", label: t("filter.styleMono"), count: facets.styles.mono },
    { value: "display", label: t("filter.styleDisplay"), count: facets.styles.display },
  ].filter((o) => o.value === "all" || o.count > 0 || filters.style === o.value);

  const weightOptions: DropdownOption[] = [
    { value: "all", label: t("filter.all"), count: facets.total },
    { value: "light", label: t("filter.weightLight"), count: facets.weights.light },
    { value: "regular", label: t("filter.weightRegular"), count: facets.weights.regular },
    { value: "medium", label: t("filter.weightMedium"), count: facets.weights.medium },
    { value: "bold", label: t("filter.weightBold"), count: facets.weights.bold },
  ].filter((o) => o.value === "all" || o.count > 0 || filters.weight === o.value);

  const brandEntries: Array<{ value: Exclude<BrandCategory, "all">; label: string }> = [
    { value: "founder", label: t("brand.founder") },
    { value: "hanyi", label: t("brand.hanyi") },
    { value: "dynafont", label: t("brand.dynafont") },
    { value: "zaozi", label: t("brand.zaozi") },
    { value: "zihun", label: t("brand.zihun") },
    { value: "ruizi", label: t("brand.ruizi") },
    { value: "arphic", label: t("brand.arphic") },
    { value: "source_noto", label: t("brand.sourceNoto") },
    { value: "alibaba", label: t("brand.alibaba") },
    { value: "zcool", label: t("brand.zcool") },
    { value: "tech_brands", label: t("brand.techBrands") },
    { value: "indie_free", label: t("brand.indieFree") },
    { value: "system_cjk", label: t("brand.systemCjk") },
    { value: "other", label: t("brand.other") },
  ];

  const brandOptions: DropdownOption[] = [
    { value: "all", label: t("filter.all"), count: facets.total },
    ...brandEntries
      .map((b) => ({
        value: b.value,
        label: b.label,
        count: facets.brands[b.value] ?? 0,
      }))
      .filter((o) => o.count > 0 || filters.brand === o.value)
      .sort((a, b) => {
        if (a.value === "other") return 1;
        if (b.value === "other") return -1;
        return b.count - a.count;
      }),
  ];

  const formatOptions: DropdownOption[] = [
    { value: "all", label: t("filter.all"), count: facets.total },
    { value: "ttf", label: "TTF", count: facets.formats.ttf },
    { value: "otf", label: "OTF", count: facets.formats.otf },
    { value: "ttc", label: "TTC", count: facets.formats.ttc },
    { value: "woff2", label: "WOFF2", count: facets.formats.woff2 },
  ].filter((o) => o.value === "all" || o.count > 0 || filters.format === o.value);

  const licenseOptions: DropdownOption[] = [
    { value: "all", label: t("filter.all"), count: facets.total },
    {
      value: "safe_commercial",
      label: t("filter.licenseSafeCommercial"),
      count: facets.licenses.safe_commercial,
    },
    {
      value: "open_source",
      label: t("license.openSource"),
      count: facets.licenses.open_source,
    },
    {
      value: "free_commercial",
      label: t("license.freeCommercial"),
      count: facets.licenses.free_commercial,
    },
    {
      value: "purchased",
      label: t("license.purchased"),
      count: facets.licenses.purchased,
    },
    {
      value: "commercial_check",
      label: t("license.check"),
      count: facets.licenses.commercial_check,
    },
    {
      value: "restricted",
      label: t("license.restricted"),
      count: facets.licenses.restricted,
    },
  ].filter((o) => o.value === "all" || o.count > 0 || filters.license === o.value);

  return (
    <div className="shrink-0 border-b border-border bg-surface/25 px-3 py-1.5 flex items-center gap-1.5 flex-wrap text-[11px] select-none">
      <Filter className="h-3 w-3 shrink-0 text-muted-foreground mr-0.5" />

      <FilterDropdown
        label={t("filter.scriptLabel")}
        activeLabel={scriptOptions.find((o) => o.value === filters.script)?.label}
        value={filters.script}
        isActive={filters.script !== "all"}
        options={scriptOptions}
        onSelect={(val) => onChange({ ...filters, script: val as ScriptCategory })}
      />

      <FilterDropdown
        label={t("filter.brandLabel")}
        activeLabel={brandOptions.find((o) => o.value === filters.brand)?.label}
        value={filters.brand}
        isActive={filters.brand !== "all"}
        options={brandOptions}
        onSelect={(val) => onChange({ ...filters, brand: val as BrandCategory })}
      />

      <FilterDropdown
        label={t("filter.styleLabel")}
        activeLabel={styleOptions.find((o) => o.value === filters.style)?.label}
        value={filters.style}
        isActive={filters.style !== "all"}
        options={styleOptions}
        onSelect={(val) => onChange({ ...filters, style: val as StyleCategory })}
      />

      <FilterDropdown
        label={t("filter.weightLabel")}
        activeLabel={weightOptions.find((o) => o.value === filters.weight)?.label}
        value={filters.weight}
        isActive={filters.weight !== "all"}
        options={weightOptions}
        onSelect={(val) => onChange({ ...filters, weight: val as WeightBucket })}
      />

      <FilterDropdown
        label={t("filter.formatLabel")}
        activeLabel={formatOptions.find((o) => o.value === filters.format)?.label}
        value={filters.format}
        isActive={filters.format !== "all"}
        options={formatOptions}
        onSelect={(val) => onChange({ ...filters, format: val as FormatFilter })}
      />

      <FilterDropdown
        label={t("filter.licenseLabel")}
        activeLabel={licenseOptions.find((o) => o.value === filters.license)?.label}
        value={filters.license}
        isActive={filters.license !== "all"}
        options={licenseOptions}
        onSelect={(val) => onChange({ ...filters, license: val as LicenseFilter })}
      />

      {(facets.italicCount > 0 ||
        facets.variableCount > 0 ||
        filters.italicOnly ||
        filters.variableOnly) && (
        <span className="h-3.5 w-px bg-border mx-0.5 shrink-0" />
      )}

      {(facets.italicCount > 0 || filters.italicOnly) && (
        <button
          type="button"
          onClick={() => onChange({ ...filters, italicOnly: !filters.italicOnly })}
          className={cn(
            "inline-flex h-6 items-center gap-1 rounded-md border px-2 transition-colors",
            filters.italicOnly
              ? "border-foreground/25 bg-accent text-foreground font-medium"
              : "border-transparent text-muted-foreground hover:bg-accent/60 hover:text-foreground"
          )}
        >
          <span>{t("filter.italic")}</span>
          <span className="font-mono text-[10px] opacity-65">{facets.italicCount}</span>
        </button>
      )}

      {(facets.variableCount > 0 || filters.variableOnly) && (
        <button
          type="button"
          onClick={() => onChange({ ...filters, variableOnly: !filters.variableOnly })}
          className={cn(
            "inline-flex h-6 items-center gap-1 rounded-md border px-2 transition-colors",
            filters.variableOnly
              ? "border-foreground/25 bg-accent text-foreground font-medium"
              : "border-transparent text-muted-foreground hover:bg-accent/60 hover:text-foreground"
          )}
        >
          <span>{t("filter.variable")}</span>
          <span className="font-mono text-[10px] opacity-65">{facets.variableCount}</span>
        </button>
      )}

      {active && (
        <button
          type="button"
          onClick={onReset}
          className="ml-auto inline-flex h-6 items-center gap-1 shrink-0 rounded-md px-2 text-muted-foreground hover:bg-accent hover:text-foreground transition-colors"
        >
          <RotateCcw className="h-3 w-3" />
          <span>{t("filter.reset")}</span>
        </button>
      )}
    </div>
  );
};
