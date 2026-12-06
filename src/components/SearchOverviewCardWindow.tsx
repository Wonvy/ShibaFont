import React, { useEffect, useRef, useState } from "react";
import { emitTo, listen } from "@tauri-apps/api/event";
import { AlertCircle, ExternalLink, Loader2, Search, Sparkles, X } from "lucide-react";
import type { SearchOverviewCardPayload } from "../lib/searchOverview";
import { getSearchOverviewCardPayload, openExternalUrl } from "../lib/tauri";

function applyCardTheme(theme: string, primaryCss?: string) {
  document.documentElement.setAttribute("data-theme", theme || "dark");
  if (primaryCss) {
    document.documentElement.style.setProperty("--primary", primaryCss);
    document.documentElement.style.setProperty("--ring", primaryCss);
  }
}

function renderFormattedText(text: string) {
  const blocks = text
    .split(/\n+/)
    .map((line) => line.trim())
    .filter(Boolean);

  return (
    <div className="space-y-1.5 select-text">
      {blocks.map((line, idx) => {
        if (line.startsWith("• ")) {
          const content = line.slice(2);
          const colonIdx = content.search(/[:：]/);
          if (colonIdx > 0 && colonIdx <= 12) {
            return (
              <div key={idx} className="flex items-start gap-1.5 leading-relaxed">
                <span className="mt-1.5 h-1.5 w-1.5 shrink-0 rounded-full bg-primary/75" />
                <span className="min-w-0 flex-1 break-words">
                  <strong className="font-semibold text-foreground">
                    {content.slice(0, colonIdx + 1)}
                  </strong>
                  <span className="text-foreground/90">{content.slice(colonIdx + 1)}</span>
                </span>
              </div>
            );
          }
          return (
            <div key={idx} className="flex items-start gap-1.5 leading-relaxed">
              <span className="mt-1.5 h-1.5 w-1.5 shrink-0 rounded-full bg-primary/75" />
              <span className="min-w-0 flex-1 break-words text-foreground/90">{content}</span>
            </div>
          );
        }

        const isHeading =
          line.length <= 28 &&
          !/[。！？.!?]$/.test(line) &&
          (idx === 0 || (idx > 0 && blocks[idx - 1].length > 24));
        if (isHeading) {
          return (
            <div
              key={idx}
              className={
                idx === 0
                  ? "text-[13px] font-semibold leading-snug text-foreground"
                  : "pt-1 text-[12.5px] font-semibold leading-snug text-foreground"
              }
            >
              {line}
            </div>
          );
        }

        return (
          <p key={idx} className="leading-relaxed text-foreground/90 break-words">
            {line}
          </p>
        );
      })}
    </div>
  );
}

/**
 * Standalone frameless side card window (`?overviewCard=1`) positioned to the right of
 * the ShibaFont main window so AI Overview never overlaps the font list.
 */
export const SearchOverviewCardWindow: React.FC = () => {
  const [payload, setPayload] = useState<SearchOverviewCardPayload | null>(null);
  const bodyRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const initialTheme = params.get("theme") || "dark";
    applyCardTheme(initialTheme);

    const parseAndApply = (raw: string | null) => {
      if (!raw) return;
      try {
        const parsed = JSON.parse(raw) as SearchOverviewCardPayload;
        applyCardTheme(parsed.theme, parsed.primaryCss);
        setPayload(parsed);
      } catch {
        // Ignore malformed payload
      }
    };

    void getSearchOverviewCardPayload().then(parseAndApply);

    let unlistenUpdate: (() => void) | null = null;
    void listen<string>("search-overview-update", (ev) => {
      parseAndApply(ev.payload);
    }).then((fn) => {
      unlistenUpdate = fn;
    });

    let unlistenScroll: (() => void) | null = null;
    void listen<{ deltaY?: number }>("search-overview-scroll", (ev) => {
      const dy = ev.payload?.deltaY ?? 0;
      if (dy && bodyRef.current) {
        bodyRef.current.scrollTop += dy;
      }
    }).then((fn) => {
      unlistenScroll = fn;
    });

    return () => {
      unlistenUpdate?.();
      unlistenScroll?.();
    };
  }, []);

  useEffect(() => {
    if (bodyRef.current) {
      bodyRef.current.scrollTop = 0;
    }
  }, [payload?.query]);

  const notifyHover = (hovering: boolean) => {
    void emitTo("main", "search-overview-card-hover", { hovering }).catch(() => {});
  };

  const notifyAction = (action: "openWindow" | "dismiss") => {
    void emitTo("main", "search-overview-card-action", { action }).catch(() => {});
  };

  const labels = payload?.labels ?? {
    loading: "正在获取 AI 摘要…",
    badgeAi: "AI Overview",
    badgeSnippet: "搜索摘要",
    badgeTitle: "搜索概览",
    openWindow: "打开小窗",
    close: "关闭",
    blocked: "当前搜索引擎触发了人机验证，请点击「打开小窗」手动查看。",
    empty: "暂未提取到摘要内容，可点击「打开小窗」查看完整搜索结果。",
  };

  const loading = !payload || payload.loading;
  const result = payload?.result ?? null;
  const error = payload?.error ?? null;
  const isAi = result?.status === "ok" && result.kind === "ai";
  const isSnippet = result?.status === "ok" && result.kind !== "ai";
  const isBlocked = result?.status === "blocked";
  const isEmpty =
    !loading &&
    !error &&
    (!result || result.status === "empty" || result.status === "timeout");

  return (
    <div
      onMouseEnter={() => notifyHover(true)}
      onMouseLeave={() => notifyHover(false)}
      className="flex h-screen w-screen flex-col overflow-hidden rounded-xl border border-border bg-popover text-[12px] text-popover-foreground"
    >
      {/* Header */}
      <div className="flex shrink-0 items-center justify-between gap-2 border-b border-border/70 bg-surface/60 px-3 py-2">
        <div className="flex min-w-0 items-center gap-1.5">
          {loading ? (
            <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-primary" />
          ) : isAi ? (
            <Sparkles className="h-3.5 w-3.5 shrink-0 text-primary" />
          ) : (
            <Search className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
          )}
          <span className="truncate font-medium text-foreground">
            {loading
              ? labels.loading
              : isAi
                ? labels.badgeAi
                : isSnippet
                  ? labels.badgeSnippet
                  : labels.badgeTitle}
          </span>
        </div>

        <div className="flex shrink-0 items-center gap-1">
          {payload?.canOpenWindow && (
            <button
              type="button"
              onClick={() => notifyAction("openWindow")}
              className="inline-flex h-6 items-center gap-1 rounded-md bg-muted/75 px-2 text-[11px] font-medium text-foreground/85 transition-colors hover:bg-accent hover:text-foreground"
            >
              <ExternalLink className="h-3 w-3" />
              <span>{labels.openWindow}</span>
            </button>
          )}
          <button
            type="button"
            onClick={() => notifyAction("dismiss")}
            aria-label={labels.close}
            className="inline-flex h-6 w-6 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>

      {/* Body */}
      <div ref={bodyRef} className="flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto p-3">
        {payload?.query && (
          <div className="shrink-0 truncate font-mono text-[11px] text-muted-foreground/80">
            {payload.query}
          </div>
        )}

        {loading && (
          <div className="space-y-2 py-2">
            <div className="h-3.5 w-3/4 animate-pulse rounded bg-muted" />
            <div className="h-3 w-full animate-pulse rounded bg-muted" />
            <div className="h-3 w-11/12 animate-pulse rounded bg-muted" />
            <div className="h-3 w-5/6 animate-pulse rounded bg-muted" />
            <div className="h-3 w-2/3 animate-pulse rounded bg-muted" />
          </div>
        )}

        {!loading && result?.status === "ok" && result.text && (
          <div className="min-h-0 flex-1">{renderFormattedText(result.text)}</div>
        )}

        {!loading && isBlocked && (
          <div className="flex items-start gap-2 rounded-lg bg-amber-500/10 px-2.5 py-2 text-[11.5px] leading-relaxed text-amber-600 dark:text-amber-400">
            <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
            <span>{labels.blocked}</span>
          </div>
        )}

        {!loading && (isEmpty || error) && (
          <div className="rounded-lg bg-muted/50 px-2.5 py-2 text-[11.5px] leading-relaxed text-muted-foreground">
            {labels.empty}
          </div>
        )}
      </div>

      {/* Footer Sources */}
      {!loading && result?.status === "ok" && result.sources && result.sources.length > 0 && (
        <div className="flex shrink-0 flex-wrap gap-1.5 border-t border-border/70 bg-surface/40 px-3 py-2">
          {result.sources.slice(0, 4).map((src) => (
            <button
              key={src.url}
              type="button"
              title={src.url}
              onClick={() => {
                void openExternalUrl(src.url).catch(() => {});
              }}
              className="inline-flex max-w-[175px] items-center gap-1 rounded-md bg-muted/70 px-2 py-0.5 text-[11px] text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
            >
              <ExternalLink className="h-2.5 w-2.5 shrink-0" />
              <span className="truncate">{src.title}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
};
