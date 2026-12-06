import React from "react";
import ReactDOM from "react-dom/client";
import { App } from "./App";
import { SearchOverviewCardWindow } from "./components/SearchOverviewCardWindow";
import { SearchWindowBar } from "./components/SearchWindowBar";
import "./index.css";

const SELECTABLE_BLOCK = ".select-text, [data-selectable]";

/** Copyable text block that already holds part of the current text selection, if any. */
function activeSelectableBlock(): HTMLElement | null {
  const sel = window.getSelection();
  if (!sel || sel.isCollapsed || !sel.anchorNode) return null;
  const node = sel.anchorNode;
  const el = node.nodeType === Node.ELEMENT_NODE ? (node as Element) : node.parentElement;
  return (el?.closest(SELECTABLE_BLOCK) as HTMLElement | null) ?? null;
}

// App-like behaviour: Ctrl/Cmd+A must not select the whole page. Editable fields keep
// native select-all; inside a copyable block the user already started selecting, it
// selects just that block. Otherwise component shortcuts (e.g. select all fonts) run.
window.addEventListener(
  "keydown",
  (e) => {
    if (!(e.ctrlKey || e.metaKey) || e.altKey || e.key.toLowerCase() !== "a") return;
    const el = e.target as HTMLElement | null;
    const editable =
      !!el &&
      (el.tagName === "TEXTAREA" ||
        el.isContentEditable ||
        (el.tagName === "INPUT" &&
          !["checkbox", "radio", "button", "submit", "range", "color", "file"].includes(
            (el as HTMLInputElement).type
          )));
    if (editable) return;
    e.preventDefault();
    const block = activeSelectableBlock();
    if (block) {
      e.stopPropagation();
      const range = document.createRange();
      range.selectNodeContents(block);
      const sel = window.getSelection();
      sel?.removeAllRanges();
      sel?.addRange(range);
    }
  },
  true
);

// Secondary frameless windows reuse this same bundle via query flags.
const params = new URLSearchParams(window.location.search);
const isSearchBar = params.has("searchbar");
const isOverviewCard = params.has("overviewCard");

ReactDOM.createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    {isSearchBar ? (
      <SearchWindowBar />
    ) : isOverviewCard ? (
      <SearchOverviewCardWindow />
    ) : (
      <App />
    )}
  </React.StrictMode>
);
