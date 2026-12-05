import React, { useEffect } from "react";
import { invoke } from "@tauri-apps/api/core";
import { ExternalLink, Monitor, Search, Smartphone, X } from "lucide-react";
import { cn } from "../lib/utils";

/**
 * The search window's own top bar (it has no OS title bar). Loaded as a separate small
 * webview above the search page; everything it needs comes in the URL, set by
 * `openSearchWindow`: window label, query, layout, theme, accent and button labels.
 */
export const SearchWindowBar: React.FC = () => {
  const params = new URLSearchParams(window.location.search);
  const label = params.get("searchbar") || "";
  const query = params.get("q") || "";
  const mobile = params.get("mobile") === "1";
  const theme = params.get("theme") || "dark";
  const primary = params.get("primary") || "";
  const text = {
    mobile: params.get("lm") || "Mobile",
    desktop: params.get("ld") || "Desktop",
    browser: params.get("lb") || "Open in browser",
    close: params.get("lc") || "Close",
  };

  useEffect(() => {
    const root = document.documentElement;
    root.setAttribute("data-theme", theme);
    if (primary) root.style.setProperty("--primary", primary);
    document.body.style.background = "transparent";
  }, [theme, primary]);

  const act = (action: string) => {
    void invoke("search_window_action", { label, action }).catch(() => {});
  };

  const iconBtn =
    "inline-flex h-7 w-7 items-center justify-center rounded-md transition-colors";

  return (
    <div
      onMouseDown={(e) => {
        if (e.button !== 0) return;
        if ((e.target as HTMLElement).closest("button")) return;
        act("drag");
      }}
      className="flex h-10 w-full select-none items-center gap-2 border-b border-border bg-surface px-3"
    >
      <Search className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
      <span title={query} className="min-w-0 flex-1 truncate text-[12.5px] text-foreground/80">
        {query}
      </span>

      <div className="flex shrink-0 items-center gap-0.5 rounded-lg bg-muted/70 p-0.5">
        <button
          type="button"
          title={text.mobile}
          aria-label={text.mobile}
          aria-pressed={mobile}
          onClick={() => !mobile && act("mobile")}
          className={cn(
            "inline-flex h-6 w-6 items-center justify-center rounded-md transition-colors",
            mobile
              ? "bg-card text-foreground shadow-card-rest"
              : "text-muted-foreground hover:text-foreground"
          )}
        >
          <Smartphone className="h-3.5 w-3.5" />
        </button>
        <button
          type="button"
          title={text.desktop}
          aria-label={text.desktop}
          aria-pressed={!mobile}
          onClick={() => mobile && act("desktop")}
          className={cn(
            "inline-flex h-6 w-6 items-center justify-center rounded-md transition-colors",
            !mobile
              ? "bg-card text-foreground shadow-card-rest"
              : "text-muted-foreground hover:text-foreground"
          )}
        >
          <Monitor className="h-3.5 w-3.5" />
        </button>
      </div>

      <button
        type="button"
        title={text.browser}
        aria-label={text.browser}
        onClick={() => act("browser")}
        className={cn(iconBtn, "text-muted-foreground hover:bg-accent/80 hover:text-foreground")}
      >
        <ExternalLink className="h-3.5 w-3.5" />
      </button>
      <button
        type="button"
        title={text.close}
        aria-label={text.close}
        onClick={() => act("close")}
        className={cn(iconBtn, "text-muted-foreground hover:bg-destructive/15 hover:text-destructive")}
      >
        <X className="h-3.5 w-3.5" />
      </button>
    </div>
  );
};
