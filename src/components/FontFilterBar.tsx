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
  onHoverEnter: () => void;
  onHoverLeave: () => void;
  options: DropdownOption[];
  onSelect: (value: string) => void;
  icon?: React.ReactNode;
  iconOnly?: boolean;
  alignRight?: boolean;
}

const WindowsOsIcon: React.FC<{ className?: string }> = ({ className }) => (
  <svg
    viewBox="0 0 16 16"
    fill="currentColor"
    aria-hidden="true"
    className={className}
  >
    <rect x="1.2" y="1.2" width="6" height="6" rx="0.6" />
    <rect x="8.8" y="1.2" width="6" height="6" rx="0.6" />
    <rect x="1.2" y="8.8" width="6" height="6" rx="0.6" />
    <rect x="8.8" y="8.8" width="6" height="6" rx="0.6" />
  </svg>
);

const MacOsIcon: React.FC<{ className?: string }> = ({ className }) => (
  <svg
    viewBox="0 0 16 16"
    fill="currentColor"
    aria-hidden="true"
    className={className}
  >
    <path d="M11.182 8.273c-.017-1.694 1.384-2.512 1.448-2.551-.792-1.158-2.022-1.316-2.456-1.334-1.033-.105-2.036.618-2.563.618-.537 0-1.348-.607-2.222-.59-1.125.017-2.177.669-2.755 1.678-1.19 2.063-.303 5.095.838 6.762.571.817 1.238 1.729 2.111 1.696.854-.034 1.173-.544 2.204-.544 1.022 0 1.321.544 2.212.526.915-.016 1.491-.821 2.044-1.644.659-.948.923-1.882.936-1.93-.021-.008-1.78-.681-1.797-2.687zM9.497 3.296c.46-.575.776-1.358.688-2.154-.667.028-1.498.458-1.976 1.019-.423.495-.8 1.305-.702 2.075.747.056 1.515-.377 1.99-.94z" />
  </svg>
);

const FilterPill: React.FC<FilterPillProps> = ({
  label,
  activeLabel,
  activeTitle,
  value,
  isActive,
  open,
  onToggle,
  onClose,
  onHoverEnter,
  onHoverLeave,
  options,
  onSelect,
  icon,
  iconOnly = false,
  alignRight = false,
}) => {
  const displayLabel = isActive ? activeLabel || label : label;
  const tooltip = isActive
    ? activeTitle
      ? `${label}: ${activeTitle}`
      : activeLabel
        ? `${label}: ${activeLabel}`
        : label
    : label;

  const triggerBtnRef = useRef<HTMLButtonElement>(null);
  const lastWheelAtRef = useRef<number>(0);
  const wheelStateRef = useRef({ options, value, onSelect });
  wheelStateRef.current = { options, value, onSelect };

  useEffect(() => {
    const el = triggerBtnRef.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      const { options: opts, value: curVal, onSelect: select } = wheelStateRef.current;
      if (opts.length <= 1) return;
      if (Math.abs(e.deltaY) < 4) return;
      e.preventDefault();
      e.stopPropagation();
      const now = performance.now();
      if (now - lastWheelAtRef.current < 120) return;
      lastWheelAtRef.current = now;
      const curIdx = opts.findIndex((o) => o.value === curVal);
      const baseIdx = curIdx >= 0 ? curIdx : 0;
      const step = e.deltaY > 0 ? 1 : -1;
      const nextIdx = (baseIdx + step + opts.length) % opts.length;
      select(opts[nextIdx].value);
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  }, []);

  return (
    <div
      onMouseEnter={onHoverEnter}
      onMouseLeave={onHoverLeave}
      className={cn("relative shrink-0", open && "z-30")}
    >
      <button
        ref={triggerBtnRef}
        type="button"
        onClick={onToggle}
        title={tooltip}
        aria-label={tooltip}
        className={cn(
          "inline-flex h-[26px] items-center justify-center rounded-md text-[11.5px] whitespace-nowrap transition-colors",
          iconOnly ? "w-[26px] px-0" : "gap-0.5 px-1.5",
          open
            ? "bg-accent/80 text-foreground font-medium"
            : isActive
              ? "text-foreground font-medium hover:bg-accent/70"
              : "text-foreground/80 hover:bg-accent/70 hover:text-foreground"
        )}
      >
        {iconOnly ? (
          icon
        ) : (
          <>
            <span className="inline-flex items-center gap-1">
              {icon}
              <span>{displayLabel}</span>
            </span>
            <ChevronDown
              className={cn(
                "h-3 w-3 shrink-0 opacity-50 transition-transform duration-150",
                open && "rotate-180 opacity-90"
              )}
            />
          </>
        )}
      </button>

      {open && (
        <div
          className={cn(
            "popover-enter absolute top-full z-50 pt-1",
            alignRight ? "right-0" : "left-0"
          )}
        >
          <div className="max-h-[280px] w-max max-w-[260px] overflow-y-auto rounded-lg border border-border/70 bg-popover/95 p-1 shadow-popover-soft backdrop-blur-md">
            {options.map((opt) => {
              const selected = opt.value === value;
              return (
                <React.Fragment key={opt.value}>
                  {opt.dividerBefore && (
                    <div className="my-0.5 h-px bg-border/70" />
                  )}
                  <button
                    type="button"
                    title={opt.title}
                    onClick={() => {
                      onSelect(opt.value);
                      onClose();
                    }}
                    className={cn(
                      "flex w-full items-center justify-between gap-2 rounded-md px-2 py-1 text-left text-[11.5px] whitespace-nowrap transition-colors",
                      selected
                        ? "bg-accent text-foreground font-medium"
                        : "text-popover-foreground hover:bg-accent/60"
                    )}
                  >
                    <span className="flex min-w-0 items-center gap-1.5">
                      {opt.icon && (
                        <span
                          className={cn(
                            "shrink-0",
                            selected ? "text-foreground" : "text-muted-foreground/80"
                          )}
                        >
                          {opt.icon}
                        </span>
                      )}
                      <span className="truncate">{opt.label}</span>
                    </span>
                    <span className="flex items-center gap-1 shrink-0">
                      {typeof opt.count === "number" && (
                        <span className="font-mono text-[11px] text-muted-foreground tabular-nums">
                          {opt.count}
                        </span>
                      )}
                      {selected && <Check className="h-3 w-3 text-foreground/80" />}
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
  const openSourceRef = useRef<"hover" | "click" | null>(null);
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
    setOpenKey((cur) => {
      if (cur === key) {
        // If opened via hover, clicking upgrades it to click-pinned instead of accidentally closing.
        if (openSourceRef.current === "hover") {
          openSourceRef.current = "click";
          return key;
        }
        openSourceRef.current = null;
        return null;
      }
      openSourceRef.current = "click";
      return key;
    });
  };

  const handleClose = () => {
    clearHoverTimers();
    openSourceRef.current = null;
    setOpenKey(null);
  };

  const handleHoverEnter = (key: string) => {
    clearHoverTimers();
    if (openKey === key) return;
    openTimerRef.current = window.setTimeout(() => {
      openTimerRef.current = null;
      openSourceRef.current = "hover";
      setOpenKey(key);
    }, 160);
  };

  const handleHoverLeave = (key: string) => {
    if (openTimerRef.current !== null) {
      window.clearTimeout(openTimerRef.current);
      openTimerRef.current = null;
    }
    // Keep click-pinned dropdowns open until outside click, Esc, option select, or second click.
    if (openSourceRef.current === "click") return;
    if (closeTimerRef.current !== null) {
      window.clearTimeout(closeTimerRef.current);
    }
    closeTimerRef.current = window.setTimeout(() => {
      closeTimerRef.current = null;
      setOpenKey((cur) => {
        if (cur === key) {
          openSourceRef.current = null;
          return null;
        }
        return cur;
      });
    }, 180);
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
        openSourceRef.current = null;
        setOpenKey(null);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        openSourceRef.current = null;
        setOpenKey(null);
      }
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
    { value: "zh_hans", label: t("filter.scriptZhHansShort"), title: t("filter.scriptZhHans"), count: facets.scripts.zh_hans },
    { value: "zh_hant", label: t("filter.scriptZhHantShort"), title: t("filter.scriptZhHant"), count: facets.scripts.zh_hant },
    { value: "ja", label: t("filter.scriptJa"), count: facets.scripts.ja },
    { value: "ko", label: t("filter.scriptKo"), count: facets.scripts.ko },
    { value: "en", label: t("filter.scriptEnShort"), title: t("filter.scriptEn"), count: facets.scripts.en },
    { value: "symbol", label: t("filter.scriptSymbolShort"), title: t("filter.scriptSymbol"), count: facets.scripts.symbol },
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
            label: t("filter.licenseSafeShort"),
            title:
              facets.licenses.purchased > 0
                ? t("filter.licenseSafeCommercial")
                : t("filter.licenseSafeCommercialFree"),
            icon: <ShieldCheck className="h-3.5 w-3.5 text-emerald-500" />,
            count: facets.licenses.safe_commercial,
          },
        ]
      : []),
    {
      value: "open_source",
      label: t("filter.licenseOpenShort"),
      icon: <span className="inline-block h-2 w-2 rounded-full bg-emerald-500" />,
      count: facets.licenses.open_source,
      dividerBefore: showSafeCommercialOption,
    },
    {
      value: "free_commercial",
      label: t("filter.licenseFreeShort"),
      icon: <span className="inline-block h-2 w-2 rounded-full bg-teal-500" />,
      count: facets.licenses.free_commercial,
    },
    {
      value: "purchased",
      label: t("filter.licensePurchasedShort"),
      icon: <span className="inline-block h-2 w-2 rounded-full bg-sky-500" />,
      count: facets.licenses.purchased,
    },
    {
      value: "system",
      label: t("filter.licenseSystemShort"),
      icon: <span className="inline-block h-2 w-2 rounded-full bg-indigo-500" />,
      count: facets.licenses.system,
    },
    {
      value: "commercial_check",
      label: t("filter.licenseCheckShort"),
      icon: <span className="inline-block h-2 w-2 rounded-full bg-amber-500" />,
      count: facets.licenses.commercial_check,
      dividerBefore: true,
    },
    {
      value: "restricted",
      label: t("filter.licenseRestrictedShort"),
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
      label: t("filter.systemOsAnyShort"),
      icon: <Monitor className="h-3 w-3 text-muted-foreground" />,
      count: facets.systemOs.any_default,
      title: t("filter.systemOsAnyHint"),
    },
    {
      value: "os_commercial",
      label: t("filter.systemOsCommercialShort"),
      icon: <ShieldCheck className="h-3 w-3 text-emerald-500" />,
      count: facets.systemOs.os_commercial,
      title: t("filter.systemOsCommercialHint"),
    },
    {
      value: "windows",
      label: t("filter.systemOsWindowsShort"),
      icon: <WindowsOsIcon className="h-3 w-3 text-sky-600 dark:text-sky-400" />,
      count: facets.systemOs.windows,
      dividerBefore: true,
      title: t("filter.systemOsWindows"),
    },
    {
      value: "macos",
      label: t("filter.systemOsMacosShort"),
      icon: <MacOsIcon className="h-3.5 w-3.5 text-foreground/80" />,
      count: facets.systemOs.macos,
      title: t("filter.systemOsMacos"),
    },
    {
      value: "both_os",
      label: t("filter.systemOsBothShort"),
      icon: (
        <span className="inline-flex items-center gap-0.5">
          <WindowsOsIcon className="h-2.5 w-2.5 text-sky-600 dark:text-sky-400" />
          <MacOsIcon className="h-3 w-3 text-foreground/80" />
        </span>
      ),
      count: facets.systemOs.both_os,
      title: t("filter.systemOsBothHint"),
    },
    {
      value: "non_default",
      label: t("filter.systemOsNonDefaultShort"),
      icon: <span className="inline-block h-1.5 w-1.5 rounded-full bg-muted-foreground/50" />,
      count: facets.systemOs.non_default,
      dividerBefore: true,
      title: t("filter.systemOsNonDefault"),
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
      label: t("filter.sortNameShort"),
      title: t("toolbar.sortName"),
      icon: <ArrowDownAZ className="h-3.5 w-3.5" />,
    },
    {
      value: "recent",
      label: t("filter.sortRecentShort"),
      title: t("toolbar.sortRecent"),
      icon: <ArrowDown className="h-3.5 w-3.5" />,
      dividerBefore: true,
    },
    {
      value: "popular",
      label: t("filter.sortPopularShort"),
      title: t("toolbar.sortPopular"),
      icon: <ArrowDownWideNarrow className="h-3.5 w-3.5" />,
    },
    {
      value: "size",
      label: t("filter.sortSizeShort"),
      title: t("toolbar.sortSize"),
      icon: <ArrowDown10 className="h-3.5 w-3.5" />,
    },
    {
      value: "weight",
      label: t("filter.sortWeightShort"),
      title: t("toolbar.sortWeight"),
      icon: <ArrowUpNarrowWide className="h-3.5 w-3.5" />,
      dividerBefore: true,
    },
    {
      value: "width_narrow",
      label: t("filter.sortWidthNarrowShort"),
      title: t("toolbar.sortWidthNarrow"),
      icon: <ArrowDownNarrowWide className="h-3.5 w-3.5" />,
    },
    {
      value: "width_wide",
      label: t("filter.sortWidthWideShort"),
      title: t("toolbar.sortWidthWide"),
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
      className="flex w-full flex-wrap items-center gap-0.5 min-w-0 select-none"
    >
      <span
        title={t("toolbar.filters")}
        className={cn(
          "hidden lg:inline-flex h-[26px] w-4 shrink-0 items-center justify-center",
          active ? "text-foreground/85" : "text-muted-foreground/70"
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
          aria-label={t("filter.quickCommercial")}
          aria-pressed={quickCommercialActive}
          className={cn(
            "inline-flex h-[26px] w-[26px] shrink-0 items-center justify-center rounded-md transition-colors hover:bg-accent/70",
            quickCommercialActive
              ? "text-emerald-600 dark:text-emerald-400"
              : "text-muted-foreground/80 hover:text-foreground"
          )}
        >
          <ShieldCheck className="h-3.5 w-3.5 shrink-0" />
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
            onHoverEnter={() => handleHoverEnter("sort")}
            onHoverLeave={() => handleHoverLeave("sort")}
            options={sortOptions}
            onSelect={(val) => onSortModeChange(val as FontSortMode)}
            icon={<ArrowUpDown className="h-3.5 w-3.5 shrink-0" />}
            iconOnly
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
            aria-label={t("filter.reset")}
            className="inline-flex h-[26px] w-[26px] shrink-0 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-accent/70 hover:text-foreground"
          >
            <RotateCcw className="h-3.5 w-3.5 shrink-0" />
          </button>
        </div>
      )}
    </div>
  );
};
