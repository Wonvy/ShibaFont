import React, { useEffect, useRef, useState } from "react";
import {
  ArrowDown,
  ArrowDown10,
  ArrowDownAZ,
  ArrowDownNarrowWide,
  ArrowDownWideNarrow,
  ArrowUpDown,
  ArrowUpNarrowWide,
  Check,
  ChevronDown,
  Filter,
  Monitor,
  RotateCcw,
  ShieldCheck,
  X,
} from "lucide-react";
import type { FontSortMode } from "../types";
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
  type SystemOsFilter,
} from "../lib/fontClassifier";
import { useI18n } from "../lib/i18n";
import { licenseHintKey } from "../lib/licenseHint";
import { cn } from "../lib/utils";

interface FontFilterBarProps {
  filters: AutoFilterState;
  facets: FilterFacets;
  shownCount?: number;
  totalCount?: number;
  sortMode?: FontSortMode;
  onSortModeChange?: (mode: FontSortMode) => void;
  onChange: (next: AutoFilterState) => void;
  onReset: () => void;
  onDropdownOpenChange?: (open: boolean) => void;
}

interface DropdownOption {
  value: string;
  label: string;
  /** Compact label used inside the active pill to prevent awkward truncation. */
  shortLabel?: string;
  count?: number;
  /** Optional leading icon or semantic color dot rendered inside the dropdown menu row. */
  icon?: React.ReactNode;
  /** Hover explanation of the option. */
  title?: string;
  /** Visual hairline divider before this option. */
  dividerBefore?: boolean;
}

interface FilterPillProps {
  label: string;
  activeLabel?: string;
  activeTitle?: string;
  value: string;
  isActive: boolean;
  open: boolean;
  onToggle: () => void;
  onClose: () => void;
  onClear: () => void;
  onHoverEnter: () => void;
  onHoverLeave: () => void;
  options: DropdownOption[];
  onSelect: (value: string) => void;
  icon?: React.ReactNode;
  alignRight?: boolean;
}

const FilterPill: React.FC<FilterPillProps> = ({
  label,
  activeLabel,
  activeTitle,
  value,
  isActive,
  open,
  onToggle,
  onClose,
  onClear,
  onHoverEnter,
  onHoverLeave,
  options,
  onSelect,
  icon,
  alignRight = false,
}) => {
  return (
    <div
      onMouseEnter={onHoverEnter}
      onMouseLeave={onHoverLeave}
      className={cn("relative min-w-[66px] flex-1 basis-[76px] max-w-[124px]", open && "z-30")}
    >
      {isActive ? (
        <div
          className={cn(
            "flex h-7 w-full items-center rounded-lg bg-primary/15 text-[12px] font-medium text-primary ring-1 ring-primary/25 transition-colors",
            open && "bg-primary/20"
          )}
          title={activeTitle ? `${label}: ${activeTitle}` : activeLabel ? `${label}: ${activeLabel}` : label}
        >
          <button
            type="button"
            onClick={onToggle}
            className="flex h-7 min-w-0 flex-1 items-center justify-between gap-1 rounded-l-lg pl-2 pr-1 hover:bg-primary/10 transition-colors"
          >
            <span className="flex min-w-0 items-center gap-1">
              {icon}
              <span className="truncate">{activeLabel || label}</span>
            </span>
            <ChevronDown
              className={cn(
                "h-3 w-3 shrink-0 opacity-70 transition-transform duration-150",
                open && "rotate-180 opacity-100"
              )}
            />
          </button>
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              onClear();
              onClose();
            }}
            aria-label={`${label}: clear`}
            className="flex h-7 w-5 shrink-0 items-center justify-center rounded-r-lg text-primary/75 hover:bg-primary/15 hover:text-primary transition-colors"
          >
            <X className="h-3 w-3" />
          </button>
        </div>
      ) : (
        <button
          type="button"
          onClick={onToggle}
          title={label}
          className={cn(
            "flex h-7 w-full items-center justify-between gap-1 rounded-lg px-2 text-[12px] whitespace-nowrap transition-colors",
            open
              ? "bg-accent text-foreground font-medium"
              : "bg-muted/55 text-foreground/85 hover:bg-accent hover:text-foreground"
          )}
        >
          <span className="flex min-w-0 items-center gap-1">
            {icon}
            <span className="truncate">{label}</span>
          </span>
          <ChevronDown
            className={cn(
              "h-3 w-3 shrink-0 opacity-55 transition-transform duration-150",
              open && "rotate-180 opacity-100"
            )}
          />
        </button>
      )}

      {open && (
        <div
          className={cn(
            "popover-enter absolute top-full z-50 pt-1.5",
            alignRight ? "right-0 sm:left-0 sm:right-auto" : "left-0"
          )}
        >
          <div className="max-h-[300px] min-w-[192px] max-w-[270px] overflow-y-auto rounded-xl border border-border/70 bg-popover/95 p-1.5 shadow-popover-soft backdrop-blur-md">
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
                      onClose();
                    }}
                    className={cn(
                      "flex w-full items-center justify-between gap-3 rounded-md px-2 py-1 text-left text-[12px] transition-colors",
                      selected
                        ? "bg-primary/15 text-foreground font-medium"
                        : "text-popover-foreground hover:bg-accent/60"
                    )}
                  >
                    <span className="flex min-w-0 items-center gap-2">
                      {opt.icon && (
                        <span
                          className={cn(
                            "shrink-0",
                            selected ? "text-primary" : "text-muted-foreground/80"
                          )}
                        >
                          {opt.icon}
                        </span>
                      )}
                      <span className="truncate">{opt.label}</span>
                    </span>
                    <span className="flex items-center gap-1.5 shrink-0">
                      {typeof opt.count === "number" && (
                        <span className="font-mono text-[11.5px] text-muted-foreground tabular-nums">
                          {opt.count}
                        </span>
                      )}
                      {selected && <Check className="h-3 w-3 text-primary" />}
                    </span>
                  </button>
                </React.Fragment>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
};

export const FontFilterBar: React.FC<FontFilterBarProps> = ({
  filters,
  facets,
  shownCount,
  totalCount,
  sortMode,
  onSortModeChange,
  onChange,
  onReset,
  onDropdownOpenChange,
}) => {
  const { t } = useI18n();
  const active = hasActiveAutoFilters(filters);
  const [openKey, setOpenKey] = useState<string | null>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  const openTimerRef = useRef<number | null>(null);
  const closeTimerRef = useRef<number | null>(null);

  const clearHoverTimers = () => {
    if (openTimerRef.current !== null) {
      window.clearTimeout(openTimerRef.current);
      openTimerRef.current = null;
    }
    if (closeTimerRef.current !== null) {
      window.clearTimeout(closeTimerRef.current);
      closeTimerRef.current = null;
    }
  };

  const handleToggle = (key: string) => {
    clearHoverTimers();
    setOpenKey((k) => (k === key ? null : key));
  };

  const handleClose = () => {
    clearHoverTimers();
    setOpenKey(null);
  };

  const handleHoverEnter = (key: string) => {
    clearHoverTimers();
    if (openKey === key) return;
    openTimerRef.current = window.setTimeout(() => {
      openTimerRef.current = null;
      setOpenKey(key);
    }, 160);
  };

  const handleHoverLeave = (key: string) => {
    if (openTimerRef.current !== null) {
      window.clearTimeout(openTimerRef.current);
      openTimerRef.current = null;
    }
    if (closeTimerRef.current !== null) {
      window.clearTimeout(closeTimerRef.current);
    }
    closeTimerRef.current = window.setTimeout(() => {
      closeTimerRef.current = null;
      setOpenKey((cur) => (cur === key ? null : cur));
    }, 140);
  };

  useEffect(() => {
    return () => {
      clearHoverTimers();
    };
  }, []);

  useEffect(() => {
    onDropdownOpenChange?.(openKey !== null);
  }, [openKey, onDropdownOpenChange]);

  useEffect(() => {
    return () => {
      onDropdownOpenChange?.(false);
    };
  }, [onDropdownOpenChange]);

  useEffect(() => {
    if (!openKey) return;
    const onDown = (e: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) {
        setOpenKey(null);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpenKey(null);
    };
    window.addEventListener("mousedown", onDown);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("mousedown", onDown);
      window.removeEventListener("keydown", onKey);
    };
  }, [openKey]);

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
  ).filter((o) => (o.count ?? 0) > 0 || filters.shape === o.value);

  const shapeTraitOptions: DropdownOption[] = (
    [
      { value: "italic", label: t("filter.italic"), count: facets.shapes.italic },
      { value: "variable", label: t("filter.variable"), count: facets.shapes.variable },
    ] as DropdownOption[]
  )
    .filter((o) => (o.count ?? 0) > 0 || filters.shape === o.value)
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
            shortLabel: t("filter.licenseSafeShort"),
            icon: <ShieldCheck className="h-3.5 w-3.5 text-emerald-500" />,
            count: facets.licenses.safe_commercial,
          },
        ]
      : []),
    {
      value: "open_source",
      label: t("license.openSource"),
      icon: <span className="inline-block h-2 w-2 rounded-full bg-emerald-500" />,
      count: facets.licenses.open_source,
      dividerBefore: showSafeCommercialOption,
    },
    {
      value: "free_commercial",
      label: t("license.freeCommercial"),
      icon: <span className="inline-block h-2 w-2 rounded-full bg-teal-500" />,
      count: facets.licenses.free_commercial,
    },
    {
      value: "purchased",
      label: t("license.purchased"),
      icon: <span className="inline-block h-2 w-2 rounded-full bg-sky-500" />,
      count: facets.licenses.purchased,
    },
    {
      value: "system",
      label: t("license.system"),
      icon: <span className="inline-block h-2 w-2 rounded-full bg-indigo-500" />,
      count: facets.licenses.system,
    },
    {
      value: "commercial_check",
      label: t("license.check"),
      icon: <span className="inline-block h-2 w-2 rounded-full bg-amber-500" />,
      count: facets.licenses.commercial_check,
      dividerBefore: true,
    },
    {
      value: "restricted",
      label: t("license.restricted"),
      icon: <span className="inline-block h-2 w-2 rounded-full bg-rose-500" />,
      count: facets.licenses.restricted,
    },
  ]
    .map((o) =>
      o.value === "all" || o.value === "safe_commercial"
        ? o
        : { ...o, title: t(licenseHintKey(o.value)) }
    )
    .filter((o) => o.value === "all" || o.count > 0 || filters.license === o.value);

  const systemOsOptions: DropdownOption[] = [
    { value: "all", label: t("filter.all"), count: facets.total },
    {
      value: "any_default",
      label: t("filter.systemOsAny"),
      shortLabel: t("filter.systemOsAnyShort"),
      icon: <Monitor className="h-3 w-3 text-muted-foreground" />,
      count: facets.systemOs.any_default,
      title: t("filter.systemOsAnyHint"),
    },
    {
      value: "os_commercial",
      label: t("filter.systemOsCommercial"),
      shortLabel: t("filter.systemOsCommercialShort"),
      icon: <ShieldCheck className="h-3 w-3 text-emerald-500" />,
      count: facets.systemOs.os_commercial,
      title: t("filter.systemOsCommercialHint"),
    },
    {
      value: "windows",
      label: t("filter.systemOsWindows"),
      shortLabel: t("filter.systemOsWindowsShort"),
      icon: (
        <span className="inline-flex w-6 justify-center rounded bg-sky-500/12 px-1 py-px font-mono text-[9.5px] font-semibold text-sky-600 dark:text-sky-400">
          Win
        </span>
      ),
      count: facets.systemOs.windows,
      dividerBefore: true,
    },
    {
      value: "macos",
      label: t("filter.systemOsMacos"),
      shortLabel: t("filter.systemOsMacosShort"),
      icon: (
        <span className="inline-flex w-6 justify-center rounded bg-indigo-500/12 px-1 py-px font-mono text-[9.5px] font-semibold text-indigo-600 dark:text-indigo-400">
          Mac
        </span>
      ),
      count: facets.systemOs.macos,
    },
    {
      value: "both_os",
      label: t("filter.systemOsBoth"),
      shortLabel: t("filter.systemOsBothShort"),
      icon: (
        <span className="inline-flex w-6 justify-center rounded bg-violet-500/12 px-1 py-px font-mono text-[9px] font-semibold text-violet-600 dark:text-violet-400">
          W·M
        </span>
      ),
      count: facets.systemOs.both_os,
      title: t("filter.systemOsBothHint"),
    },
    {
      value: "non_default",
      label: t("filter.systemOsNonDefault"),
      shortLabel: t("filter.systemOsNonDefaultShort"),
      icon: <span className="inline-block h-1.5 w-1.5 rounded-full bg-muted-foreground/50" />,
      count: facets.systemOs.non_default,
      dividerBefore: true,
    },
  ];

  const cloudOptions: DropdownOption[] = [
    { value: "all", label: t("filter.all"), count: facets.total },
    { value: "on_cloud", label: t("filter.cloudOn"), count: facets.onCloudCount },
    {
      value: "local_only",
      label: t("filter.cloudLocalOnly"),
      count: facets.total - facets.onCloudCount,
    },
  ];

  const sortOptions: DropdownOption[] = [
    {
      value: "name",
      label: t("toolbar.sortName"),
      icon: <ArrowDownAZ className="h-3.5 w-3.5" />,
    },
    {
      value: "recent",
      label: t("toolbar.sortRecent"),
      icon: <ArrowDown className="h-3.5 w-3.5" />,
      dividerBefore: true,
    },
    {
      value: "popular",
      label: t("toolbar.sortPopular"),
      icon: <ArrowDownWideNarrow className="h-3.5 w-3.5" />,
    },
    {
      value: "size",
      label: t("toolbar.sortSize"),
      icon: <ArrowDown10 className="h-3.5 w-3.5" />,
    },
    {
      value: "weight",
      label: t("toolbar.sortWeight"),
      icon: <ArrowUpNarrowWide className="h-3.5 w-3.5" />,
      dividerBefore: true,
    },
    {
      value: "width_narrow",
      label: t("toolbar.sortWidthNarrow"),
      icon: <ArrowDownNarrowWide className="h-3.5 w-3.5" />,
    },
    {
      value: "width_wide",
      label: t("toolbar.sortWidthWide"),
      icon: <ArrowDownWideNarrow className="h-3.5 w-3.5" />,
    },
  ];

  const activeCount =
    (filters.license !== "all" ? 1 : 0) +
    (filters.systemOs !== "all" ? 1 : 0) +
    (filters.script !== "all" ? 1 : 0) +
    (filters.style !== "all" ? 1 : 0) +
    (filters.shape !== "all" ? 1 : 0) +
    (filters.brand !== "all" ? 1 : 0) +
    (filters.cloud !== "all" ? 1 : 0) +
    (filters.format !== "all" ? 1 : 0);

  const activeLicenseOpt = licenseOptions.find((o) => o.value === filters.license);
  const activeSystemOsOpt = systemOsOptions.find((o) => o.value === filters.systemOs);
  const quickCommercialActive = filters.license === "safe_commercial";

  return (
    <div
      ref={rootRef}
      className="flex w-full flex-wrap items-center gap-1 min-w-0 select-none"
    >
      <span
        title={t("toolbar.filters")}
        className={cn(
          "hidden lg:inline-flex h-7 w-5 shrink-0 items-center justify-center",
          active ? "text-primary" : "text-muted-foreground/70"
        )}
      >
        <Filter className="h-3.5 w-3.5" />
      </span>

      {showSafeCommercialOption && (
        <button
          type="button"
          onClick={() => {
            handleClose();
            onChange({
              ...filters,
              license: quickCommercialActive ? "all" : "safe_commercial",
            });
          }}
          title={t("filter.quickCommercialTooltip")}
          aria-pressed={quickCommercialActive}
          className={cn(
            "inline-flex h-7 shrink-0 items-center gap-1 rounded-lg px-2 text-[12px] whitespace-nowrap transition-colors",
            quickCommercialActive
              ? "bg-emerald-500/15 font-medium text-emerald-700 ring-1 ring-emerald-500/30 dark:text-emerald-300"
              : "bg-muted/55 text-foreground/80 hover:bg-accent hover:text-foreground"
          )}
        >
          <ShieldCheck
            className={cn(
              "h-3.5 w-3.5 shrink-0",
              quickCommercialActive
                ? "text-emerald-600 dark:text-emerald-400"
                : "text-emerald-600/75 dark:text-emerald-400/75"
            )}
          />
          <span>{t("filter.quickCommercial")}</span>
        </button>
      )}

      <FilterPill
        label={t("filter.licenseLabel")}
        activeLabel={activeLicenseOpt?.shortLabel || activeLicenseOpt?.label}
        activeTitle={activeLicenseOpt?.label}
        value={filters.license}
        isActive={filters.license !== "all"}
        open={openKey === "license"}
        onToggle={() => handleToggle("license")}
        onClose={handleClose}
        onClear={() => onChange({ ...filters, license: "all" })}
        onHoverEnter={() => handleHoverEnter("license")}
        onHoverLeave={() => handleHoverLeave("license")}
        options={licenseOptions}
        onSelect={(val) => onChange({ ...filters, license: val as LicenseFilter })}
      />

      <FilterPill
        label={t("filter.systemOsLabel")}
        activeLabel={activeSystemOsOpt?.shortLabel || activeSystemOsOpt?.label}
        activeTitle={activeSystemOsOpt?.label}
        value={filters.systemOs}
        isActive={filters.systemOs !== "all"}
        open={openKey === "systemOs"}
        onToggle={() => handleToggle("systemOs")}
        onClose={handleClose}
        onClear={() => onChange({ ...filters, systemOs: "all" })}
        onHoverEnter={() => handleHoverEnter("systemOs")}
        onHoverLeave={() => handleHoverLeave("systemOs")}
        options={systemOsOptions}
        onSelect={(val) => onChange({ ...filters, systemOs: val as SystemOsFilter })}
      />

      <FilterPill
        label={t("filter.scriptLabel")}
        activeLabel={scriptOptions.find((o) => o.value === filters.script)?.label}
        value={filters.script}
        isActive={filters.script !== "all"}
        open={openKey === "script"}
        onToggle={() => handleToggle("script")}
        onClose={handleClose}
        onClear={() => onChange({ ...filters, script: "all" })}
        onHoverEnter={() => handleHoverEnter("script")}
        onHoverLeave={() => handleHoverLeave("script")}
        options={scriptOptions}
        onSelect={(val) => onChange({ ...filters, script: val as ScriptCategory })}
      />

      <FilterPill
        label={t("filter.styleLabel")}
        activeLabel={styleOptions.find((o) => o.value === filters.style)?.label}
        value={filters.style}
        isActive={filters.style !== "all"}
        open={openKey === "style"}
        onToggle={() => handleToggle("style")}
        onClose={handleClose}
        onClear={() => onChange({ ...filters, style: "all" })}
        onHoverEnter={() => handleHoverEnter("style")}
        onHoverLeave={() => handleHoverLeave("style")}
        options={styleOptions}
        onSelect={(val) => onChange({ ...filters, style: val as StyleCategory })}
      />

      <FilterPill
        label={t("filter.shapeLabel")}
        activeLabel={shapeOptions.find((o) => o.value === filters.shape)?.label}
        value={filters.shape}
        isActive={filters.shape !== "all"}
        open={openKey === "shape"}
        onToggle={() => handleToggle("shape")}
        onClose={handleClose}
        onClear={() => onChange({ ...filters, shape: "all" })}
        onHoverEnter={() => handleHoverEnter("shape")}
        onHoverLeave={() => handleHoverLeave("shape")}
        options={shapeOptions}
        onSelect={(val) => onChange({ ...filters, shape: val as FontShapeFilter })}
      />

      <FilterPill
        label={t("filter.brandLabel")}
        activeLabel={brandOptions.find((o) => o.value === filters.brand)?.label}
        value={filters.brand}
        isActive={filters.brand !== "all"}
        open={openKey === "brand"}
        onToggle={() => handleToggle("brand")}
        onClose={handleClose}
        onClear={() => onChange({ ...filters, brand: "all" })}
        onHoverEnter={() => handleHoverEnter("brand")}
        onHoverLeave={() => handleHoverLeave("brand")}
        options={brandOptions}
        onSelect={(val) => onChange({ ...filters, brand: val as BrandCategory })}
      />

      <FilterPill
        label={t("filter.cloudLabel")}
        activeLabel={cloudOptions.find((o) => o.value === filters.cloud)?.label}
        value={filters.cloud}
        isActive={filters.cloud !== "all"}
        open={openKey === "cloud"}
        onToggle={() => handleToggle("cloud")}
        onClose={handleClose}
        onClear={() => onChange({ ...filters, cloud: "all" })}
        onHoverEnter={() => handleHoverEnter("cloud")}
        onHoverLeave={() => handleHoverLeave("cloud")}
        options={cloudOptions}
        onSelect={(val) => onChange({ ...filters, cloud: val as CloudFilter })}
      />

      {sortMode && onSortModeChange && (
        <>
          <span className="mx-0.5 h-3.5 w-px shrink-0 bg-border/70" />
          <FilterPill
            label={t("toolbar.sortShort")}
            activeLabel={sortOptions.find((o) => o.value === sortMode)?.label}
            value={sortMode}
            isActive={sortMode !== "name"}
            open={openKey === "sort"}
            onToggle={() => handleToggle("sort")}
            onClose={handleClose}
            onClear={() => onSortModeChange("name")}
            onHoverEnter={() => handleHoverEnter("sort")}
            onHoverLeave={() => handleHoverLeave("sort")}
            options={sortOptions}
            onSelect={(val) => onSortModeChange(val as FontSortMode)}
            icon={<ArrowUpDown className="hidden md:inline-block h-3 w-3 shrink-0 opacity-70" />}
            alignRight
          />
        </>
      )}

      {active && (
        <div className="ml-auto flex shrink-0 items-center gap-1.5 pl-1">
          {typeof shownCount === "number" && typeof totalCount === "number" && (
            <span className="hidden md:inline font-mono text-[11px] text-muted-foreground tabular-nums">
              {shownCount} / {totalCount}
            </span>
          )}
          <button
            type="button"
            onClick={() => {
              onReset();
              handleClose();
            }}
            title={
              typeof shownCount === "number" && typeof totalCount === "number"
                ? t("filter.activeHint", {
                    count: activeCount,
                    shown: shownCount,
                    total: totalCount,
                  })
                : t("filter.reset")
            }
            className="inline-flex h-7 shrink-0 items-center gap-1 rounded-lg px-2 text-[11.5px] text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
          >
            <RotateCcw className="h-3 w-3 shrink-0" />
            <span className="hidden sm:inline">{t("filter.reset")}</span>
          </button>
        </div>
      )}
    </div>
  );
};
