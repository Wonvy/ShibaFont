import { useSyncExternalStore } from "react";
import { emitTo, listen } from "@tauri-apps/api/event";
import type { SearchOverviewResult } from "../types";
import {
  cancelSearchOverview,
  fetchSearchOverview,
  hideSearchOverviewCard,
  isTauriRuntime,
  showSearchOverviewCard,
} from "./tauri";

export interface SearchOverviewAnchor {
  left: number;
  top: number;
  right: number;
  bottom: number;
  width: number;
  height: number;
}

export interface SearchOverviewLabels {
  loading: string;
  badgeAi: string;
  badgeSnippet: string;
  badgeTitle: string;
  openWindow: string;
  close: string;
  blocked: string;
  empty: string;
}

export interface SearchOverviewCardPayload {
  theme: string;
  primaryCss: string;
  query: string;
  loading: boolean;
  result: SearchOverviewResult | null;
  error: string | null;
  canOpenWindow: boolean;
  labels: SearchOverviewLabels;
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
const HIDE_GRACE_MS = 380;
const MAX_CACHE_ENTRIES = 64;

const DEFAULT_LABELS_ZH: SearchOverviewLabels = {
  loading: "正在获取 AI 摘要…",
  badgeAi: "AI Overview",
  badgeSnippet: "搜索摘要",
  badgeTitle: "搜索概览",
  openWindow: "打开小窗",
  close: "关闭",
  blocked: "当前搜索引擎触发了人机验证，无法后台预览，请点击右上角「打开小窗」手动查看。",
  empty: "暂未提取到摘要内容，可点击右上角「打开小窗」查看完整搜索结果。",
};

const DEFAULT_LABELS_EN: SearchOverviewLabels = {
  loading: "Fetching AI overview…",
  badgeAi: "AI Overview",
  badgeSnippet: "Search Summary",
  badgeTitle: "Search Overview",
  openWindow: "Open window",
  close: "Close",
  blocked:
    "The search engine requested human verification. Click \"Open window\" above to view it directly.",
  empty: "No summary extracted yet. Click \"Open window\" to view the full results.",
};

const cache = new Map<string, SearchOverviewResult>();
const listeners = new Set<() => void>();

let state: SearchOverviewPopoverState = INITIAL_STATE;
let dwellTimer: number | null = null;
let hideTimer: number | null = null;
let activeToken = 0;
let cardListenersWired = false;
let wheelListenerWired = false;
let triggerHovered = false;
let localScrollHandler: ((deltaY: number) => void) | null = null;
let currentLabels: SearchOverviewLabels = DEFAULT_LABELS_ZH;

const SEARCH_OVERVIEW_CARD_LABEL = "search-overview-card";

function isOverviewReady(s: SearchOverviewPopoverState): boolean {
  return Boolean(
    s.visible && !s.loading && s.result?.status === "ok" && s.result.text.trim()
  );
}

/**
 * Forwards a vertical wheel delta to the active search overview card (desktop side
 * window via Tauri event, or in-page popover via local callback).
 */
export function scrollSearchOverview(deltaY: number): boolean {
  if (!state.visible || !deltaY) return false;
  if (isTauriRuntime()) {
    void emitTo(SEARCH_OVERVIEW_CARD_LABEL, "search-overview-scroll", {
      deltaY,
    }).catch(() => {});
    return true;
  }
  if (localScrollHandler) {
    localScrollHandler(deltaY);
    return true;
  }
  return false;
}

export function registerSearchOverviewLocalScroller(
  handler: ((deltaY: number) => void) | null
) {
  localScrollHandler = handler;
}

function ensureWheelListener() {
  if (wheelListenerWired || typeof window === "undefined") return;
  wheelListenerWired = true;
  window.addEventListener(
    "wheel",
    (e: WheelEvent) => {
      if (!triggerHovered || !state.visible || !state.anchor) return;
      if (e.ctrlKey || e.metaKey) return;
      // Guard against stale hover state if the trigger moved or unmounted without mouseleave.
      const pad = 6;
      const a = state.anchor;
      const inside =
        e.clientX >= a.left - pad &&
        e.clientX <= a.right + pad &&
        e.clientY >= a.top - pad &&
        e.clientY <= a.bottom + pad;
      if (!inside) {
        triggerHovered = false;
        return;
      }
      e.preventDefault();
      e.stopPropagation();
      keepSearchOverviewOpen();
      const unit = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? 240 : 1;
      scrollSearchOverview(e.deltaY * unit);
    },
    { capture: true, passive: false }
  );
}

function emit() {
  listeners.forEach((l) => l());
}

function syncSideCard(next: SearchOverviewPopoverState) {
  if (!isTauriRuntime()) return;
  if (!next.visible || !next.anchor) {
    void hideSearchOverviewCard();
    return;
  }
  const theme = document.documentElement.getAttribute("data-theme") || "dark";
  const primaryCss = getComputedStyle(document.documentElement)
    .getPropertyValue("--primary")
    .trim();
  const payload: SearchOverviewCardPayload = {
    theme,
    primaryCss,
    query: next.query,
    loading: next.loading,
    result: next.result,
    error: next.error,
    canOpenWindow: Boolean(next.onOpenWindow),
    labels: currentLabels,
  };
  void showSearchOverviewCard(next.anchor.top, payload);
}

function setState(next: SearchOverviewPopoverState) {
  state = next;
  emit();
  syncSideCard(next);
}

function ensureCardListeners() {
  if (cardListenersWired || !isTauriRuntime()) return;
  cardListenersWired = true;
  void listen<{ hovering?: boolean }>("search-overview-card-hover", (ev) => {
    if (ev.payload?.hovering) {
      keepSearchOverviewOpen();
    } else {
      cancelSearchOverviewHover();
    }
  });
  void listen<{ action?: string }>("search-overview-card-action", (ev) => {
    const act = ev.payload?.action;
    if (act === "openWindow") {
      const fn = state.onOpenWindow;
      dismissSearchOverviewNow();
      fn?.();
    } else if (act === "dismiss") {
      dismissSearchOverviewNow();
    }
  });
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

export function setSearchOverviewLocale(locale: string) {
  currentLabels = locale.startsWith("en") ? DEFAULT_LABELS_EN : DEFAULT_LABELS_ZH;
}

/**
 * Starts a hover-dwell timer over a search icon. After 550ms, fetches the search page's
 * AI overview in a hidden background webview (or serves immediately from memory cache)
 * and displays it in a frameless right-side card window beside ShibaFont.
 */
export function scheduleSearchOverview(opts: {
  url: string;
  query: string;
  rect: DOMRect | SearchOverviewAnchor;
  onOpenWindow: () => void;
}) {
  if (!isTauriRuntime()) return;
  ensureCardListeners();
  ensureWheelListener();
  clearTimers();
  triggerHovered = true;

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

/** Called when the mouse leaves the search icon or the overview card. */
export function cancelSearchOverviewHover() {
  triggerHovered = false;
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

/** Called when the mouse enters the overview card so the user can read or click links. */
export function keepSearchOverviewOpen() {
  if (hideTimer !== null) {
    window.clearTimeout(hideTimer);
    hideTimer = null;
  }
}

/** Immediately hides the overview card and aborts any in-flight hidden webview load. */
export function dismissSearchOverviewNow() {
  triggerHovered = false;
  const wasLoading = state.loading;
  clearTimers();
  activeToken++;
  if (state.visible || state.loading) {
    setState(INITIAL_STATE);
  } else if (isTauriRuntime()) {
    void hideSearchOverviewCard();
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
const getReadySnapshot = () => isOverviewReady(state);

export function useSearchOverviewState(): SearchOverviewPopoverState {
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}

export function useSearchOverviewReady(): boolean {
  return useSyncExternalStore(subscribe, getReadySnapshot, getReadySnapshot);
}
