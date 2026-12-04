import React, { useEffect, useMemo, useState } from "react";
import {
  Check,
  ChevronDown,
  ChevronUp,
  Cloud,
  Loader2,
  Palette,
  Pencil,
  Plus,
  Trash2,
  X,
} from "lucide-react";
import type { FontRecord } from "../types";
import {
  CUSTOM_STYLE_MAX_LEN,
  STYLE_CATEGORIES,
  customStyleName,
  customStyleValue,
  isCustomStyle,
  normalizeCustomStyleName,
  styleLabel,
} from "../lib/fontClassifier";
import {
  addCustomStyle,
  isRegistryCustomStyle,
  moveCustomStyle,
  removeCustomStyle,
  renameCustomStyle,
  useStyleOptions,
} from "../lib/customStyles";
import { useI18n } from "../lib/i18n";
import { Button } from "./ui/button";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "./ui/dialog";

/** Sentinel option value used by style <select>s to open the manager. */
export const NEW_STYLE_OPTION = "__new_style__";

interface StyleCategoryManagerProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  fonts: FontRecord[];
  /** When set, the newly created style is handed back (e.g. to apply to a selection). */
  onCreated?: (value: string) => void;
  /** Short description of what onCreated will apply to, shown under the input. */
  applyHint?: string;
  /** Moves every font using `from` to `to` (rename). Without it, rename is hidden. */
  onMigrate?: (from: string, to: string, fontIds: string[]) => Promise<void>;
}

export const StyleCategoryManager: React.FC<StyleCategoryManagerProps> = ({
  open,
  onOpenChange,
  fonts,
  onCreated,
  applyHint,
  onMigrate,
}) => {
  const { t } = useI18n();
  const options = useStyleOptions(fonts);
  const [name, setName] = useState("");
  const [editing, setEditing] = useState<{ from: string; text: string } | null>(null);
  const [renaming, setRenaming] = useState(false);

  useEffect(() => {
    if (open) {
      setName("");
      setEditing(null);
    }
  }, [open]);

  const usage = useMemo(() => {
    const m = new Map<string, number>();
    for (const f of fonts) {
      if (f.styleOverride) m.set(f.styleOverride, (m.get(f.styleOverride) || 0) + 1);
    }
    return m;
  }, [fonts]);

  const customs = options.filter(isCustomStyle);
  const ownCustoms = customs.filter((v) => !isRegistryCustomStyle(v));
  const clean = normalizeCustomStyleName(name);
  const builtinLabels = new Set(STYLE_CATEGORIES.map((s) => styleLabel(s, t)));
  const duplicate =
    clean.length > 0 &&
    (customs.includes(customStyleValue(clean)) || builtinLabels.has(clean));

  const commitRename = async () => {
    if (!editing || renaming || !onMigrate) return;
    const nextName = normalizeCustomStyleName(editing.text);
    const target = nextName ? customStyleValue(nextName) : "";
    if (!nextName || target === editing.from) {
      setEditing(null);
      return;
    }
    if (customs.includes(target as never) || builtinLabels.has(nextName)) return;
    setRenaming(true);
    try {
      const ids = fonts.filter((f) => f.styleOverride === editing.from).map((f) => f.id);
      const to = renameCustomStyle(editing.from, nextName);
      if (to) await onMigrate(editing.from, to, ids);
      setEditing(null);
    } finally {
      setRenaming(false);
    }
  };

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!clean || duplicate) return;
    const value = addCustomStyle(clean);
    setName("");
    if (value && onCreated) {
      onCreated(value);
      onOpenChange(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2 text-[15px]">
            <Palette className="h-4 w-4 text-primary" />
            <span>{t("styleMgr.title")}</span>
          </DialogTitle>
          <p className="text-[12px] leading-relaxed text-muted-foreground">
            {t("styleMgr.desc")}
          </p>
        </DialogHeader>

        <form onSubmit={submit} className="mt-1 space-y-1.5">
          <div className="flex items-center gap-2">
            <input
              autoFocus
              type="text"
              value={name}
              maxLength={CUSTOM_STYLE_MAX_LEN}
              onChange={(e) => setName(e.target.value)}
              placeholder={t("styleMgr.placeholder")}
              className="h-8 flex-1 rounded-lg border border-border bg-background px-2.5 text-xs text-foreground placeholder:text-muted-foreground/70 focus:border-primary focus:outline-none"
            />
            <Button
              type="submit"
              size="sm"
              disabled={!clean || duplicate}
              className="h-8 gap-1.5 px-3 text-xs"
            >
              <Plus className="h-3.5 w-3.5" />
              <span>{onCreated ? t("styleMgr.addAndApply") : t("styleMgr.add")}</span>
            </Button>
          </div>
          {duplicate ? (
            <p className="text-[11.5px] text-amber-600 dark:text-amber-400">
              {t("styleMgr.duplicate")}
            </p>
          ) : applyHint ? (
            <p className="text-[11.5px] text-muted-foreground">{applyHint}</p>
          ) : null}
        </form>

        <div className="mt-2 space-y-2">
          <div className="text-[11.5px] font-medium text-muted-foreground">
            {t("styleMgr.builtin")}
          </div>
          <div className="flex flex-wrap gap-1.5">
            {STYLE_CATEGORIES.map((s) => (
              <span
                key={s}
                className="inline-flex h-6 items-center gap-1.5 rounded-md border border-border bg-muted/40 px-2 text-[11.5px] text-foreground"
              >
                {styleLabel(s, t)}
                <span className="font-mono text-[10.5px] text-muted-foreground tabular-nums">
                  {usage.get(s) || 0}
                </span>
              </span>
            ))}
          </div>

          <div className="pt-1 text-[11.5px] font-medium text-muted-foreground">
            {t("styleMgr.custom")}
          </div>
          {customs.length === 0 ? (
            <div className="rounded-lg border border-dashed border-border px-3 py-4 text-center text-[12px] text-muted-foreground">
              {t("styleMgr.empty")}
            </div>
          ) : (
            <div className="max-h-56 divide-y divide-border overflow-y-auto rounded-lg border border-border">
              {customs.map((v) => {
                const used = usage.get(v) || 0;
                const fromCloud = isRegistryCustomStyle(v);
                const isEditing = editing?.from === v;
                const editName = isEditing ? normalizeCustomStyleName(editing.text) : "";
                const editClash =
                  isEditing &&
                  !!editName &&
                  customStyleValue(editName) !== v &&
                  (customs.includes(customStyleValue(editName)) || builtinLabels.has(editName));
                return (
                  <div key={v} className="flex h-9 items-center gap-2 px-3 text-[12px]">
                    {isEditing ? (
                      <input
                        autoFocus
                        value={editing.text}
                        maxLength={CUSTOM_STYLE_MAX_LEN}
                        disabled={renaming}
                        onChange={(e) => setEditing({ from: v, text: e.target.value })}
                        onKeyDown={(e) => {
                          if (e.key === "Enter") {
                            e.preventDefault();
                            void commitRename();
                          } else if (e.key === "Escape") {
                            e.preventDefault();
                            e.stopPropagation();
                            setEditing(null);
                          }
                        }}
                        title={editClash ? t("styleMgr.duplicate") : undefined}
                        className={`h-7 min-w-0 flex-1 rounded-md border bg-background px-2 text-[12px] focus:outline-none ${
                          editClash ? "border-amber-500" : "border-primary"
                        }`}
                      />
                    ) : (
                      <span className="flex min-w-0 flex-1 items-center gap-1.5">
                        <span className="truncate text-foreground">{customStyleName(v)}</span>
                        {fromCloud && (
                          <span
                            title={t("styleMgr.fromCloud")}
                            className="inline-flex shrink-0 items-center gap-0.5 rounded bg-sky-500/12 px-1 text-[10.5px] text-sky-600 dark:text-sky-400"
                          >
                            <Cloud className="h-2.5 w-2.5" />
                            {t("styleMgr.cloudBadge")}
                          </span>
                        )}
                      </span>
                    )}
                    <span className="shrink-0 font-mono text-[11px] text-muted-foreground tabular-nums">
                      {t("styleMgr.usedBy", { count: used })}
                    </span>
                    {isEditing ? (
                      <>
                        <button
                          type="button"
                          disabled={renaming || editClash || !editName}
                          title={t("styleMgr.renameConfirm", { count: used })}
                          onClick={() => void commitRename()}
                          className="inline-flex h-6 w-6 items-center justify-center rounded-md text-primary hover:bg-primary/10 disabled:opacity-35"
                        >
                          {renaming ? (
                            <Loader2 className="h-3.5 w-3.5 animate-spin" />
                          ) : (
                            <Check className="h-3.5 w-3.5" />
                          )}
                        </button>
                        <button
                          type="button"
                          disabled={renaming}
                          onClick={() => setEditing(null)}
                          className="inline-flex h-6 w-6 items-center justify-center rounded-md text-muted-foreground hover:bg-accent"
                        >
                          <X className="h-3.5 w-3.5" />
                        </button>
                      </>
                    ) : (
                      <>
                        {!fromCloud && ownCustoms.length > 1 && (
                          <span className="flex shrink-0 flex-col">
                            <button
                              type="button"
                              disabled={ownCustoms.indexOf(v) <= 0}
                              title={t("styleMgr.moveUp")}
                              onClick={() => moveCustomStyle(v, -1)}
                              className="inline-flex h-3.5 w-5 items-center justify-center rounded text-muted-foreground hover:bg-accent hover:text-foreground disabled:opacity-25"
                            >
                              <ChevronUp className="h-3 w-3" />
                            </button>
                            <button
                              type="button"
                              disabled={ownCustoms.indexOf(v) >= ownCustoms.length - 1}
                              title={t("styleMgr.moveDown")}
                              onClick={() => moveCustomStyle(v, 1)}
                              className="inline-flex h-3.5 w-5 items-center justify-center rounded text-muted-foreground hover:bg-accent hover:text-foreground disabled:opacity-25"
                            >
                              <ChevronDown className="h-3 w-3" />
                            </button>
                          </span>
                        )}
                        {onMigrate && (
                          <button
                            type="button"
                            title={t("styleMgr.rename")}
                            onClick={() => setEditing({ from: v, text: customStyleName(v) })}
                            className="inline-flex h-6 w-6 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
                          >
                            <Pencil className="h-3.5 w-3.5" />
                          </button>
                        )}
                        <button
                          type="button"
                          disabled={used > 0 || fromCloud}
                          title={
                            fromCloud
                              ? t("styleMgr.cloudLocked")
                              : used > 0
                                ? t("styleMgr.inUse")
                                : t("styleMgr.remove")
                          }
                          onClick={() => removeCustomStyle(v)}
                          className="inline-flex h-6 w-6 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-rose-500/10 hover:text-rose-600 disabled:cursor-not-allowed disabled:opacity-35 disabled:hover:bg-transparent disabled:hover:text-muted-foreground"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
};
