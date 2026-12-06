import React, { useState } from "react";
import { Mouse, Search } from "lucide-react";
import { useSearchOverviewReady } from "../lib/searchOverview";
import { cn } from "../lib/utils";

/**
 * Only mounted while the trigger button itself is hovered so non-hovered rows
 * never subscribe to the search-overview store.
 */
const HoveredSearchGlyph: React.FC<{ iconClassName?: string }> = ({
  iconClassName = "h-3.5 w-3.5",
}) => {
  const ready = useSearchOverviewReady();
  if (ready) {
    return <Mouse className={cn(iconClassName, "text-primary")} />;
  }
  return <Search className={iconClassName} />;
};

export interface SearchOverviewTriggerButtonProps
  extends Omit<React.ButtonHTMLAttributes<HTMLButtonElement>, "children"> {
  iconClassName?: string;
  /** Whether hover-overview is enabled for this trigger. */
  overviewEnabled?: boolean;
}

/**
 * Search icon button that temporarily swaps its Search glyph for a Mouse scroll-wheel
 * glyph while hovered and its AI overview summary has finished loading, signaling that
 * the user can scroll the overview card directly with the mouse wheel.
 */
export const SearchOverviewTriggerButton: React.FC<SearchOverviewTriggerButtonProps> = ({
  iconClassName = "h-3.5 w-3.5",
  overviewEnabled = true,
  onMouseEnter,
  onMouseLeave,
  ...rest
}) => {
  const [hovered, setHovered] = useState(false);

  return (
    <button
      type="button"
      {...rest}
      onMouseEnter={(e) => {
        if (overviewEnabled) setHovered(true);
        onMouseEnter?.(e);
      }}
      onMouseLeave={(e) => {
        if (hovered) setHovered(false);
        onMouseLeave?.(e);
      }}
    >
      {hovered && overviewEnabled ? (
        <HoveredSearchGlyph iconClassName={iconClassName} />
      ) : (
        <Search className={iconClassName} />
      )}
    </button>
  );
};
