import { useSyncExternalStore } from "react";
import type { FontRecord } from "../types";

/**
 * Dragging fonts from the list onto a sidebar collection OR watched folder (or 2nd-level subfolder).
 *
 * Built on mouse events rather than HTML5 drag-and-drop: the Tauri window keeps
 * native file drops on (for importing fonts), and on Windows that stops HTML5
 * drag events from firing inside the webview.
 *
 * Drop targets carry either:
 *   - `data-collection-drop="<collection id>"`
 *   - `data-folder-drop-id="<folder id>" data-folder-drop-path="<dir path>" data-folder-drop-name="<label>"`
 */

export interface FontDragPayload {
  fonts: FontRecord[];
  label: string;
}

export interface FolderDropTarget {
  folderId: string;
  targetDir: string;
  folderName: string;
}

export type FontDropTarget =
  | { kind: "collection"; collectionId: string }
  | ({ kind: "folder" } & FolderDropTarget);

export interface FontDragState extends FontDragPayload {
  x: number;
  y: number;
  /** Collection under the pointer, if any. */
  overCollectionId: string | null;
  /** Watched folder or 2nd-level subfolder under the pointer, if any. */
  overFolder: FolderDropTarget | null;
}

/** Pointer travel (px) before a press on a card becomes a drag. */
const DRAG_THRESHOLD = 5;

let current: FontDragState | null = null;
const listeners = new Set<() => void>();
let disarmActive: (() => void) | null = null;

function setState(next: FontDragState | null) {
  current = next;
  for (const l of listeners) l();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** The drag in progress, or null. */
export function useFontDrag(): FontDragState | null {
  return useSyncExternalStore(subscribe, () => current, () => null);
}

export function folderDropTargetAt(x: number, y: number): FolderDropTarget | null {
  if (typeof document === "undefined") return null;
  const el = document.elementFromPoint(x, y);
  const target = el?.closest<HTMLElement>("[data-folder-drop-path]");
  if (!target) return null;
  const folderId = target.dataset.folderDropId || "";
  const targetDir = target.dataset.folderDropPath || "";
  const folderName = target.dataset.folderDropName || targetDir;
  if (!folderId || !targetDir) return null;
  return { folderId, targetDir, folderName };
}

function collectionAt(x: number, y: number): string | null {
  if (typeof document === "undefined") return null;
  const el = document.elementFromPoint(x, y);
  const target = el?.closest<HTMLElement>("[data-collection-drop]");
  return target?.dataset.collectionDrop || null;
}

/** Swallow the click that follows the mouseup, so a drag does not also select or apply the card. */
function suppressNextClick() {
  const block = (ev: MouseEvent) => {
    ev.stopPropagation();
    ev.preventDefault();
  };
  window.addEventListener("click", block, { capture: true, once: true });
  window.setTimeout(() => window.removeEventListener("click", block, { capture: true }), 0);
}

/**
 * Call on mousedown over a font card. Nothing happens until the pointer moves past
 * a few pixels; a plain click still behaves as a click.
 */
export function armFontDrag(
  start: { clientX: number; clientY: number },
  getPayload: () => FontDragPayload | null,
  onDrop: (target: FontDropTarget, fonts: FontRecord[]) => void
) {
  disarmActive?.();

  const startX = start.clientX;
  const startY = start.clientY;
  let payload: FontDragPayload | null = null;
  let started = false;
  let cancelled = false;
  const body = document.body;
  const prevUserSelect = body.style.userSelect;
  const prevCursor = body.style.cursor;

  const endVisuals = () => {
    if (!started) return;
    body.style.userSelect = prevUserSelect;
    body.style.cursor = prevCursor;
    setState(null);
  };

  const disarm = () => {
    window.removeEventListener("mousemove", onMove, true);
    window.removeEventListener("mouseup", onUp, true);
    window.removeEventListener("keydown", onKey, true);
    window.removeEventListener("blur", onBlur);
    endVisuals();
    if (disarmActive === disarm) disarmActive = null;
  };

  const onMove = (ev: MouseEvent) => {
    if (cancelled) return;
    if (!started) {
      if (Math.hypot(ev.clientX - startX, ev.clientY - startY) < DRAG_THRESHOLD) return;
      payload = getPayload();
      if (!payload || payload.fonts.length === 0) {
        disarm();
        return;
      }
      started = true;
      window.getSelection()?.removeAllRanges();
      body.style.userSelect = "none";
      body.style.cursor = "grabbing";
    }
    const overCollectionId = collectionAt(ev.clientX, ev.clientY);
    const overFolder = overCollectionId ? null : folderDropTargetAt(ev.clientX, ev.clientY);
    setState({
      ...(payload as FontDragPayload),
      x: ev.clientX,
      y: ev.clientY,
      overCollectionId,
      overFolder,
    });
  };

  const onUp = (ev: MouseEvent) => {
    const wasDragging = started && !cancelled;
    const colId = wasDragging ? collectionAt(ev.clientX, ev.clientY) : null;
    const fld = wasDragging && !colId ? folderDropTargetAt(ev.clientX, ev.clientY) : null;
    const fonts = payload?.fonts || [];
    if (started) suppressNextClick();
    disarm();
    if (fonts.length === 0) return;
    if (colId) {
      onDrop({ kind: "collection", collectionId: colId }, fonts);
    } else if (fld) {
      onDrop({ kind: "folder", ...fld }, fonts);
    }
  };

  const onKey = (ev: KeyboardEvent) => {
    if (ev.key !== "Escape" || !started || cancelled) return;
    ev.preventDefault();
    ev.stopPropagation();
    cancelled = true;
    // Keep listening for the mouseup so its click is still swallowed.
    endVisuals();
  };

  const onBlur = () => disarm();

  window.addEventListener("mousemove", onMove, true);
  window.addEventListener("mouseup", onUp, true);
  window.addEventListener("keydown", onKey, true);
  window.addEventListener("blur", onBlur);
  disarmActive = disarm;
}
