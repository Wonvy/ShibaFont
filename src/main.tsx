import React from "react";
import ReactDOM from "react-dom/client";
import { App } from "./App";
import { SearchOverviewCardWindow } from "./components/SearchOverviewCardWindow";
import { SearchWindowBar } from "./components/SearchWindowBar";
import { appendAppLog } from "./lib/tauri";
import "./index.css";

interface RootErrorBoundaryState {
  error: Error | null;
}

class RootErrorBoundary extends React.Component<
  { children: React.ReactNode },
  RootErrorBoundaryState
> {
  state: RootErrorBoundaryState = { error: null };

  static getDerivedStateFromError(error: Error): RootErrorBoundaryState {
    return { error };
  }

  componentDidCatch(error: Error, info: React.ErrorInfo): void {
    console.error("[ShibaFont] Uncaught UI error:", error, info.componentStack);
    void appendAppLog(
      "ERROR",
      "ui",
      `Uncaught UI error: ${error.message || String(error)}`
    ).catch(() => {});
  }

  render() {
    if (!this.state.error) {
      return this.props.children;
    }
    return (
      <div
        style={{
          minHeight: "100vh",
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          padding: "24px",
          background: "hsl(var(--background, 224 11% 8.6%))",
          color: "hsl(var(--foreground, 210 10% 96%))",
          fontFamily: "system-ui, -apple-system, 'Segoe UI', sans-serif",
        }}
      >
        <div
          style={{
            maxWidth: "420px",
            width: "100%",
            padding: "20px 24px",
            borderRadius: "12px",
            border: "1px solid hsl(var(--border, 224 9% 22%))",
            background: "hsl(var(--card, 224 11% 12%))",
            textAlign: "center",
          }}
        >
          <div style={{ fontSize: "15px", fontWeight: 600, marginBottom: "8px" }}>
            界面渲染遇到异常
          </div>
          <div
            style={{
              fontSize: "12px",
              opacity: 0.72,
              marginBottom: "16px",
              wordBreak: "break-word",
            }}
          >
            {this.state.error.message || String(this.state.error)}
          </div>
          <button
            type="button"
            onClick={() => window.location.reload()}
            style={{
              padding: "7px 18px",
              borderRadius: "8px",
              border: "none",
              cursor: "pointer",
              fontSize: "13px",
              fontWeight: 500,
              background: "hsl(var(--primary, 234 57% 60%))",
              color: "#fff",
            }}
          >
            重新加载界面
          </button>
        </div>
      </div>
    );
  }
}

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
    <RootErrorBoundary>
      {isSearchBar ? (
        <SearchWindowBar />
      ) : isOverviewCard ? (
        <SearchOverviewCardWindow />
      ) : (
        <App />
      )}
    </RootErrorBoundary>
  </React.StrictMode>
);
