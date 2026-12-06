import { useSyncExternalStore } from "react";
import type { SearchOverviewResult } from "../types";
import { cancelSearchOverview, fetchSearchOverview, isTauriRuntime } from "./tauri";

export interface SearchOverviewAnchor {
  left: number;
  top: number;
  right: number;
  bottom: number;
  width: number;
  height: number;
}

export interface SearchOverviewPopoverState {
  visible: boolean;
  query: string;
  url: string;
  anchor: SearchOverviewAnchor | null;
  loading: boolean;
  result: SearchOverviewResult | null;
  error: string | null;
  onOpenWindow: (() => void) | null;
}

const INITIAL_STATE: SearchOverviewPopoverState = {
  visible: false,
  query: "",
  url: "",
  anchor: null,
  loading: false,
  result: null,
  error: null,
  onOpenWindow: null,
};

const HOVER_DWELL_MS = 550;
const HIDE_GRACE_MS = 220;
const MAX_CACHE_ENTRIES = 64;

const cache = new Map<string, SearchOverviewResult>();
const listeners = new Set<() => void>();

let state: SearchOverviewPopoverState = INITIAL_STATE;
let dwellTimer: number | null = null;
let hideTimer: number | null = null;
let activeToken = 0;

function emit() {
  listeners.forEach((l) => l());
}

function setState(next: SearchOverviewPopoverState) {
  state = next;
  emit();
}

function clearTimers() {
  if (dwellTimer !== null) {
    window.clearTimeout(dwellTimer);
    dwellTimer = null;
  }
  if (hideTimer !== null) {
    window.clearTimeout(hideTimer);
    hideTimer = null;
  }
}

function rememberCache(url: string, res: SearchOverviewResult) {
  if (res.status !== "ok" || !res.text.trim()) return;
  if (cache.has(url)) cache.delete(url);
  cache.set(url, res);
  if (cache.size > MAX_CACHE_ENTRIES) {
    const oldest = cache.keys().next().value;
    if (oldest) cache.delete(oldest);
  }
}

/**
 * Starts a hover-dwell timer over a search icon. After 550ms, fetches the search page's
 * AI overview in a hidden background webview (or serves immediately from memory cache).
 */
export function scheduleSearchOverview(opts: {
  url: string;
  query: string;
  rect: DOMRect | SearchOverviewAnchor;
  onOpenWindow: () => void;
}) {
  if (!isTauriRuntime()) return;
  clearTimers();

  const anchor: SearchOverviewAnchor = {
    left: opts.rect.left,
    top: opts.rect.top,
    right: opts.rect.right,
    bottom: opts.rect.bottom,
    width: opts.rect.width,
    height: opts.rect.height,
  };

  // If already showing the exact same URL, just keep it open and update anchor.
  if (state.visible && state.url === opts.url) {
    setState({ ...state, anchor, onOpenWindow: opts.onOpenWindow });
    return;
  }

  const token = ++activeToken;
  dwellTimer = window.setTimeout(() => {
    dwellTimer = null;
    if (token !== activeToken) return;

    const cached = cache.get(opts.url);
    if (cached) {
      setState({
        visible: true,
        query: opts.query,
        url: opts.url,
        anchor,
        loading: false,
        result: cached,
        error: null,
        onOpenWindow: opts.onOpenWindow,
      });
      return;
    }

    setState({
      visible: true,
      query: opts.query,
      url: opts.url,
      anchor,
      loading: true,
      result: null,
      error: null,
      onOpenWindow: opts.onOpenWindow,
    });

    void fetchSearchOverview(opts.url)
      .then((res) => {
        if (token !== activeToken) return;
        if (res.status === "cancelled") return;
        rememberCache(opts.url, res);
        setState({
          visible: true,
          query: opts.query,
          url: opts.url,
          anchor,
          loading: false,
          result: res,
          error: null,
          onOpenWindow: opts.onOpenWindow,
        });
      })
      .catch((err) => {
        if (token !== activeToken) return;
        setState({
          visible: true,
          query: opts.query,
          url: opts.url,
          anchor,
          loading: false,
          result: null,
          error: String(err instanceof Error ? err.message : err),
          onOpenWindow: opts.onOpenWindow,
        });
      });
  }, HOVER_DWELL_MS);
}

/** Called when the mouse leaves the search icon or the popover. */
export function cancelSearchOverviewHover() {
  if (dwellTimer !== null) {
    window.clearTimeout(dwellTimer);
    dwellTimer = null;
  }
  if (!state.visible) return;
  if (hideTimer !== null) window.clearTimeout(hideTimer);
  hideTimer = window.setTimeout(() => {
    hideTimer = null;
    dismissSearchOverviewNow();
  }, HIDE_GRACE_MS);
}

/** Called when the mouse enters the popover itself so the user can read or click links. */
export function keepSearchOverviewOpen() {
  if (hideTimer !== null) {
    window.clearTimeout(hideTimer);
    hideTimer = null;
  }
}

/** Immediately hides the popover and aborts any in-flight hidden webview load. */
export function dismissSearchOverviewNow() {
  const wasLoading = state.loading;
  clearTimers();
  activeToken++;
  if (state.visible || state.loading) {
    setState(INITIAL_STATE);
  }
  if (wasLoading) {
    void cancelSearchOverview();
  }
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

const getSnapshot = () => state;

export function useSearchOverviewState(): SearchOverviewPopoverState {
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}
