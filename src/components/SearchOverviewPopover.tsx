import React from "react";
import { createPortal } from "react-dom";
import {
  AlertCircle,
  ExternalLink,
  Loader2,
  Search,
  Sparkles,
  X,
} from "lucide-react";
import {
  cancelSearchOverviewHover,
  dismissSearchOverviewNow,
  keepSearchOverviewOpen,
  registerSearchOverviewLocalScroller,
  setSearchOverviewLocale,
  useSearchOverviewState,
} from "../lib/searchOverview";
import { isTauriRuntime, openExternalUrl } from "../lib/tauri";
import { useI18n } from "../lib/i18n";

export const SearchOverviewPopover: React.FC = () => {
  const { t, locale } = useI18n();
  const ov = useSearchOverviewState();
  const bodyRef = React.useRef<HTMLDivElement>(null);

  React.useEffect(() => {
    setSearchOverviewLocale(locale);
  }, [locale]);

  React.useEffect(() => {
    if (isTauriRuntime()) return;
    registerSearchOverviewLocalScroller((deltaY) => {
      if (bodyRef.current) {
        bodyRef.current.scrollTop += deltaY;
      }
    });
    return () => registerSearchOverviewLocalScroller(null);
  }, []);

  React.useEffect(() => {
    if (bodyRef.current) {
      bodyRef.current.scrollTop = 0;
    }
  }, [ov.query]);

  // In Tauri desktop, the overview renders in a dedicated frameless right-side window
  // (`search-overview-card`) outside the main window so it never covers font cards.
  if (isTauriRuntime() || !ov.visible || !ov.anchor || typeof document === "undefined") {
    return null;
  }

  const vw = typeof window !== "undefined" ? window.innerWidth : 1280;
  const vh = typeof window !== "undefined" ? window.innerHeight : 720;
  const PAD = 10;
  const GAP = 8;
  const width = Math.min(368, vw - PAD * 2);
  const left =
    ov.anchor.right + GAP + width <= vw - PAD
      ? ov.anchor.right + GAP
      : Math.max(PAD, vw - width - PAD);
  const top = Math.max(PAD, Math.min(ov.anchor.top - 40, vh - 360 - PAD));
  const posStyle: React.CSSProperties = { left, top, width };

  const isAi = ov.result?.status === "ok" && ov.result.kind === "ai";
  const isSnippet = ov.result?.status === "ok" && ov.result.kind !== "ai";
  const isBlocked = ov.result?.status === "blocked";
  const isEmpty =
    !ov.loading &&
    !ov.error &&
    (!ov.result || ov.result.status === "empty" || ov.result.status === "timeout");

  const handleOpenWindow = () => {
    const fn = ov.onOpenWindow;
    dismissSearchOverviewNow();
    fn?.();
  };

  return createPortal(
    <div
      style={posStyle}
      onMouseEnter={keepSearchOverviewOpen}
      onMouseLeave={cancelSearchOverviewHover}
      onClick={(e) => e.stopPropagation()}
      className="fixed z-[120] rounded-xl border border-border bg-popover/98 text-[12px] text-popover-foreground shadow-popover-soft backdrop-blur-md animate-fade-in"
    >
      {/* Header */}
      <div className="flex items-center justify-between gap-2 border-b border-border/60 px-3 py-2">
        <div className="flex min-w-0 items-center gap-1.5">
          {ov.loading ? (
            <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-primary" />
          ) : isAi ? (
            <Sparkles className="h-3.5 w-3.5 shrink-0 text-primary" />
          ) : (
            <Search className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
          )}
          <span className="truncate font-medium text-foreground">
            {ov.loading
              ? t("searchOverview.loading")
              : isAi
                ? t("searchOverview.badgeAi")
                : isSnippet
                  ? t("searchOverview.badgeSnippet")
                  : t("searchOverview.badgeTitle")}
          </span>
        </div>

        <div className="flex shrink-0 items-center gap-1">
          {ov.onOpenWindow && (
            <button
              type="button"
              onClick={handleOpenWindow}
              className="inline-flex h-6 items-center gap-1 rounded-md bg-muted/70 px-2 text-[11px] font-medium text-foreground/85 transition-colors hover:bg-accent hover:text-foreground"
            >
              <ExternalLink className="h-3 w-3" />
              <span>{t("searchOverview.openWindow")}</span>
            </button>
          )}
          <button
            type="button"
            onClick={dismissSearchOverviewNow}
            aria-label={t("search.close")}
            className="inline-flex h-6 w-6 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>

      {/* Body */}
      <div className="p-3 space-y-2">
        <div className="truncate font-mono text-[11px] text-muted-foreground/80">
          {ov.query}
        </div>

        {ov.loading && (
          <div className="space-y-1.5 py-1">
            <div className="h-3 w-11/12 animate-pulse rounded bg-muted" />
            <div className="h-3 w-full animate-pulse rounded bg-muted" />
            <div className="h-3 w-4/5 animate-pulse rounded bg-muted" />
          </div>
        )}

        {!ov.loading && ov.result?.status === "ok" && ov.result.text && (
          <>
            <div
              ref={bodyRef}
              className="max-h-56 overflow-y-auto whitespace-pre-line break-words text-[12px] leading-relaxed text-foreground/95 pr-0.5"
            >
              {ov.result.text}
            </div>
            {ov.result.sources && ov.result.sources.length > 0 && (
              <div className="flex flex-wrap gap-1.5 border-t border-border/60 pt-2">
                {ov.result.sources.slice(0, 3).map((src) => (
                  <button
                    key={src.url}
                    type="button"
                    title={src.url}
                    onClick={() => {
                      void openExternalUrl(src.url).catch(() => {});
                    }}
                    className="inline-flex max-w-[155px] items-center gap-1 rounded-md bg-muted/65 px-2 py-0.5 text-[11px] text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
                  >
                    <ExternalLink className="h-2.5 w-2.5 shrink-0" />
                    <span className="truncate">{src.title}</span>
                  </button>
                ))}
              </div>
            )}
          </>
        )}

        {!ov.loading && isBlocked && (
          <div className="flex items-start gap-2 rounded-lg bg-amber-500/10 px-2.5 py-2 text-[11.5px] leading-relaxed text-amber-600 dark:text-amber-400">
            <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
            <span>{t("searchOverview.blocked")}</span>
          </div>
        )}

        {!ov.loading && (isEmpty || ov.error) && (
          <div className="rounded-lg bg-muted/50 px-2.5 py-2 text-[11.5px] leading-relaxed text-muted-foreground">
            {t("searchOverview.empty")}
          </div>
        )}
      </div>
    </div>,
    document.body
  );
};
