import { useMemo, useSyncExternalStore } from "react";
import type { FontRecord } from "../types";
import {
  STYLE_CATEGORIES,
  customStyleValue,
  isCustomStyle,
  normalizeCustomStyleName,
  type CustomStyleCategory,
  type StyleValue,
} from "./fontClassifier";

/**
 * Custom style categories. The user's own list lives in AppSettings.customStyles
 * (persisted by the backend); lists announced by the cloud license registry arrive
 * in AppSettings.registryCustomStyles. App.tsx hydrates this store from settings.
 */

const LEGACY_STORAGE_KEY = "shibafont_custom_styles";
const listeners = new Set<() => void>();
let saved: CustomStyleCategory[] = [];
let registry: CustomStyleCategory[] = [];
let combined: CustomStyleCategory[] = [];
let persist: ((list: string[]) => void) | null = null;

function clean(list: unknown): CustomStyleCategory[] {
  const out: CustomStyleCategory[] = [];
  if (Array.isArray(list)) {
    for (const v of list) {
      if (typeof v === "string" && isCustomStyle(v) && !out.includes(v)) out.push(v);
    }
  }
  return out;
}

function emit() {
  const next = [...saved, ...registry.filter((v) => !saved.includes(v))];
  if (next.length !== combined.length || next.some((v, i) => v !== combined[i])) {
    combined = next;
  }
  listeners.forEach((l) => l());
}

function readLegacy(): CustomStyleCategory[] {
  try {
    return clean(JSON.parse(window.localStorage.getItem(LEGACY_STORAGE_KEY) || "[]"));
  } catch {
    return [];
  }
}

/** Called by App whenever settings load/change. */
export function hydrateCustomStyles(
  savedList: string[] | undefined,
  registryList: string[] | undefined,
  persistFn: (list: string[]) => void
) {
  persist = persistFn;
  saved = clean(savedList);
  registry = clean(registryList);
  // One-time migration from the old localStorage-only store.
  const legacy = readLegacy();
  if (legacy.length) {
    window.localStorage.removeItem(LEGACY_STORAGE_KEY);
    const merged = [...saved, ...legacy.filter((v) => !saved.includes(v))];
    if (merged.length !== saved.length) {
      saved = merged;
      persist(saved);
    }
  }
  emit();
}

function setSaved(next: CustomStyleCategory[]) {
  saved = next;
  persist?.(saved);
  emit();
}

/** Adds a custom style by display name; returns its stored value (or null if empty). */
export function addCustomStyle(name: string): CustomStyleCategory | null {
  const cleanName = normalizeCustomStyleName(name);
  if (!cleanName) return null;
  const value = customStyleValue(cleanName);
  if (!saved.includes(value)) setSaved([...saved, value]);
  return value;
}

/** Replaces `from` with a new name in the saved list (fonts are migrated by the caller). */
export function renameCustomStyle(from: string, toName: string): CustomStyleCategory | null {
  const cleanName = normalizeCustomStyleName(toName);
  if (!cleanName) return null;
  const to = customStyleValue(cleanName);
  const idx = saved.indexOf(from as CustomStyleCategory);
  const next = saved.filter((v) => v !== to);
  if (idx >= 0) next.splice(Math.min(idx, next.length), 0, to);
  else next.push(to);
  setSaved(next.filter((v) => v !== from));
  return to;
}

/** Moves a saved custom style one step up (-1) or down (+1) in the option order. */
export function moveCustomStyle(value: string, dir: -1 | 1) {
  const i = saved.indexOf(value as CustomStyleCategory);
  const j = i + dir;
  if (i < 0 || j < 0 || j >= saved.length) return;
  const next = [...saved];
  [next[i], next[j]] = [next[j], next[i]];
  setSaved(next);
}

export function removeCustomStyle(value: string) {
  setSaved(saved.filter((v) => v !== value));
}

/** Registry-announced styles can't be deleted locally, only hidden by republishing. */
export function isRegistryCustomStyle(value: string): boolean {
  return registry.includes(value as CustomStyleCategory) && !saved.includes(value as CustomStyleCategory);
}

function subscribe(l: () => void) {
  listeners.add(l);
  return () => {
    listeners.delete(l);
  };
}

const snapshot = () => combined;

/** Non-hook snapshot of all known custom styles (for prompts and other non-React code). */
export function getSavedCustomStyles(): CustomStyleCategory[] {
  return combined;
}

export function useSavedCustomStyles(): CustomStyleCategory[] {
  return useSyncExternalStore(subscribe, snapshot, snapshot);
}

/**
 * All style options: built-ins first, then saved/registry custom styles, then any
 * custom style already present on fonts.
 */
export function useStyleOptions(fonts?: FontRecord[]): StyleValue[] {
  const known = useSavedCustomStyles();
  return useMemo(() => {
    const out: StyleValue[] = [...STYLE_CATEGORIES, ...known];
    const seen = new Set<string>(out);
    for (const f of fonts || []) {
      const v = f.styleOverride;
      if (isCustomStyle(v) && !seen.has(v)) {
        seen.add(v);
        out.push(v);
      }
    }
    return out;
  }, [known, fonts]);
}
