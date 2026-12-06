import React from "react";
import { Folder, Tag } from "lucide-react";
import type { FontCollection } from "../types";
import { useFontDrag } from "../lib/fontDrag";
import { useI18n } from "../lib/i18n";
import { cn } from "../lib/utils";

/** Label that follows the pointer while fonts are dragged onto a collection or watched folder. */
export const FontDragGhost: React.FC<{ collections: FontCollection[] }> = ({ collections }) => {
  const drag = useFontDrag();
  const { t } = useI18n();
  if (!drag) return null;

  const colTarget = drag.overCollectionId
    ? collections.find((c) => c.id === drag.overCollectionId)
    : null;
  const folderTarget = drag.overFolder;
  const hasTarget = Boolean(colTarget || folderTarget);

  return (
    <div
      className={cn(
        "pointer-events-none fixed z-[90] flex max-w-[280px] flex-col gap-0.5 rounded-lg px-2.5 py-1.5 text-[12px] shadow-popover-soft",
        hasTarget ? "bg-primary text-primary-foreground" : "bg-card text-foreground"
      )}
      style={{ left: drag.x + 14, top: drag.y + 12 }}
    >
      <span className="flex min-w-0 items-center gap-1.5 font-medium">
        {folderTarget ? (
          <Folder className="h-3 w-3 shrink-0" />
        ) : (
          <Tag className="h-3 w-3 shrink-0" />
        )}
        <span className="truncate">{drag.label}</span>
      </span>
      <span
        className={cn(
          "truncate",
          hasTarget ? "text-primary-foreground/85" : "text-muted-foreground"
        )}
      >
        {folderTarget
          ? t("drag.dropIntoFolder", { name: folderTarget.folderName })
          : colTarget
            ? t("drag.dropInto", { name: colTarget.name })
            : t("drag.hint")}
      </span>
    </div>
  );
};
