import React, { useEffect, useRef, useState } from "react";
import { Check, ChevronDown, RotateCcw } from "lucide-react";
import {
  hasActiveAutoFilters,
  styleLabel,
  type AutoFilterState,
  type BrandCategory,
  type CloudFilter,
  type FilterFacets,
  type FontShapeFilter,
  type LicenseFilter,
  type ScriptCategory,
  type StyleCategory,
} from "../lib/fontClassifier";
import { useI18n } from "../lib/i18n";
import { licenseHintKey } from "../lib/licenseHint";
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
  /** Hover explanation of the option. */
  title?: string;
  /** Visual hairline divider before this option. */
  dividerBefore?: boolean;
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
          "inline-flex h-6 shrink-0 items-center gap-1 rounded-lg px-2.5 text-[12px] whitespace-nowrap transition-colors",
          isActive
            ? "bg-primary/15 text-primary font-medium"
            : "bg-muted/65 text-muted-foreground hover:bg-accent hover:text-foreground"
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
        <div className="absolute left-0 top-[calc(100%+4px)] z-50 min-w-[164px] max-h-72 overflow-y-auto rounded-xl bg-popover/95 p-1.5 shadow-popover-soft backdrop-blur-md">
          {options.map((opt) => {
            const selected = opt.value === value;
            return (
              <React.Fragment key={opt.value}>
                {opt.dividerBefore && (
                  <div className="my-1 h-px bg-border/70" />
                )}
                <button
                  type="button"
                  title={opt.title}
                  onClick={() => {
                    onSelect(opt.value);
                    setOpen(false);
                  }}
                  className={cn(
                    "flex w-full items-center justify-between gap-3 rounded-md px-2 py-1 text-left text-[12px] transition-colors",
                    selected
                      ? "bg-accent text-foreground font-medium"
                      : "text-popover-foreground hover:bg-accent/60"
                  )}
                >
                  <span className="truncate">{opt.label}</span>
                  <span className="flex items-center gap-1.5 shrink-0">
                    <span className="font-mono text-[12px] text-muted-foreground tabular-nums">
                      {opt.count}
                    </span>
                    {selected && <Check className="h-3 w-3 text-foreground" />}
                  </span>
                </button>
              </React.Fragment>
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
    { value: "zh_hans", label: t("filter.scriptZhHans"), count: facets.scripts.zh_hans },
    { value: "zh_hant", label: t("filter.scriptZhHant"), count: facets.scripts.zh_hant },
    { value: "ja", label: t("filter.scriptJa"), count: facets.scripts.ja },
    { value: "ko", label: t("filter.scriptKo"), count: facets.scripts.ko },
    { value: "en", label: t("filter.scriptEn"), count: facets.scripts.en },
    { value: "symbol", label: t("filter.scriptSymbol"), count: facets.scripts.symbol },
  ];

  const customStyleEntries = Object.entries(facets.customStyles)
    .sort((a, b) => b[1] - a[1])
    .map(([value, count]) => ({ value, label: styleLabel(value, t), count }));

  const styleOptions: DropdownOption[] = [
    { value: "all", label: t("filter.all"), count: facets.total },
    ...customStyleEntries,
    {
      value: "none",
      label: t("filter.styleUnclassified"),
      count: facets.unclassifiedStyleCount,
      dividerBefore: customStyleEntries.length > 0,
    },
  ].filter(
    (o) =>
      o.value === "all" ||
      o.value === "none" ||
      o.count > 0 ||
      filters.style === o.value
  );

  const shapeWeightOptions: DropdownOption[] = (
    [
      { value: "light", label: t("filter.weightLight"), count: facets.shapes.light },
      { value: "regular", label: t("filter.weightRegular"), count: facets.shapes.regular },
      { value: "medium", label: t("filter.weightMedium"), count: facets.shapes.medium },
      { value: "bold", label: t("filter.weightBold"), count: facets.shapes.bold },
    ] as DropdownOption[]
  ).filter((o) => o.count > 0 || filters.shape === o.value);

  const shapeTraitOptions: DropdownOption[] = (
    [
      { value: "italic", label: t("filter.italic"), count: facets.shapes.italic },
      { value: "variable", label: t("filter.variable"), count: facets.shapes.variable },
    ] as DropdownOption[]
  )
    .filter((o) => o.count > 0 || filters.shape === o.value)
    .map((o, idx) => ({
      ...o,
      dividerBefore: idx === 0 && shapeWeightOptions.length > 0,
    }));

  const shapeOptions: DropdownOption[] = [
    { value: "all", label: t("filter.all"), count: facets.total },
    ...shapeWeightOptions,
    ...shapeTraitOptions,
  ];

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

  const showSafeCommercialOption =
    filters.license === "safe_commercial" ||
    (facets.licenses.safe_commercial > 0 && facets.licenses.safe_commercial < facets.total);

  const licenseOptions: DropdownOption[] = [
    { value: "all", label: t("filter.all"), count: facets.total },
    ...(showSafeCommercialOption
      ? [
          {
            value: "safe_commercial",
            label:
              facets.licenses.purchased > 0
                ? t("filter.licenseSafeCommercial")
                : t("filter.licenseSafeCommercialFree"),
            count: facets.licenses.safe_commercial,
          },
        ]
      : []),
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
      value: "system",
      label: t("license.system"),
      count: facets.licenses.system,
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
  ]
    .map((o) =>
      o.value === "all" || o.value === "safe_commercial"
        ? o
        : { ...o, title: t(licenseHintKey(o.value)) }
    )
    .filter((o) => o.value === "all" || o.count > 0 || filters.license === o.value);

  const cloudOptions: DropdownOption[] = [
    { value: "all", label: t("filter.all"), count: facets.total },
    { value: "on_cloud", label: t("filter.cloudOn"), count: facets.onCloudCount },
    {
      value: "local_only",
      label: t("filter.cloudLocalOnly"),
      count: facets.total - facets.onCloudCount,
    },
  ];

  return (
    <div className="mx-4 mb-2 shrink-0 rounded-xl bg-surface/65 px-2.5 py-1.5 flex items-center gap-1.5 flex-wrap text-[12px] select-none">

      <FilterDropdown
        label={t("filter.licenseLabel")}
        activeLabel={licenseOptions.find((o) => o.value === filters.license)?.label}
        value={filters.license}
        isActive={filters.license !== "all"}
        options={licenseOptions}
        onSelect={(val) => onChange({ ...filters, license: val as LicenseFilter })}
      />

      <FilterDropdown
        label={t("filter.cloudLabel")}
        activeLabel={cloudOptions.find((o) => o.value === filters.cloud)?.label}
        value={filters.cloud}
        isActive={filters.cloud !== "all"}
        options={cloudOptions}
        onSelect={(val) => onChange({ ...filters, cloud: val as CloudFilter })}
      />

      <span className="mx-0.5 h-4 w-px shrink-0 bg-border" />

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
        label={t("filter.shapeLabel")}
        activeLabel={shapeOptions.find((o) => o.value === filters.shape)?.label}
        value={filters.shape}
        isActive={filters.shape !== "all"}
        options={shapeOptions}
        onSelect={(val) => onChange({ ...filters, shape: val as FontShapeFilter })}
      />

      {active && (
        <button
          type="button"
          onClick={onReset}
          className="inline-flex h-6 items-center gap-1 shrink-0 whitespace-nowrap rounded-lg px-2 text-muted-foreground hover:bg-accent hover:text-foreground transition-colors"
        >
          <RotateCcw className="h-3 w-3" />
          <span>{t("filter.reset")}</span>
        </button>
      )}
    </div>
  );
};
