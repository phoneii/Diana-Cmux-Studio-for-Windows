/**
 * M6: browser pane top-chrome (address bar), styled after cmux's BrowserPanel
 * + BrowserChromeMetrics (see docs/assets/built-in-browser.png):
 *   - a thin toolbar row: back / forward / reload navigation glyphs (base 12pt,
 *     26px hit target), then a favicon, then the omnibar URL field (12pt text,
 *     18px field height), then the page title.
 *   - back/forward disable when the view can't navigate that way.
 * The actual page is a native WebContentsView composited by main below this
 * chrome; the chrome only reads nav state (main push) and drives navigation.
 */
import { memo, useEffect, useRef, useState } from "react";
import type { BrowserSurfaceState } from "../shared/ipc";

export interface BrowserChromeProps {
  surfaceId: string;
}

const EMPTY: BrowserSurfaceState = {
  surfaceId: "",
  url: "",
  title: "",
  canGoBack: false,
  canGoForward: false,
  loading: false,
  favicon: null,
  secure: false,
};

function BrowserChromeImpl({ surfaceId }: BrowserChromeProps) {
  const [state, setState] = useState<BrowserSurfaceState>(EMPTY);
  // The editable address-bar value. Follows the committed URL unless the user
  // is actively editing (focused), so a background navigation doesn't clobber
  // a half-typed address.
  const [draft, setDraft] = useState("");
  const editingRef = useRef(false);

  useEffect(() => {
    let alive = true;
    void window.cwinmux.getBrowserState(surfaceId).then((s) => {
      if (alive && s) {
        setState(s);
        if (!editingRef.current) setDraft(s.url);
      }
    });
    const off = window.cwinmux.onBrowserState((s) => {
      if (s.surfaceId !== surfaceId) return;
      setState(s);
      if (!editingRef.current) setDraft(s.url);
    });
    return () => {
      alive = false;
      off();
    };
  }, [surfaceId]);

  const submit = (): void => {
    const value = draft.trim();
    if (value.length === 0) return;
    window.cwinmux.browserNavigate({ surfaceId, action: "loadURL", url: value });
    editingRef.current = false;
  };

  return (
    <div className="browser-chrome" data-surface-id={surfaceId}>
      <button
        type="button"
        className="browser-nav-btn"
        title="Back"
        disabled={!state.canGoBack}
        onClick={() => window.cwinmux.browserNavigate({ surfaceId, action: "back" })}
      >
        ‹
      </button>
      <button
        type="button"
        className="browser-nav-btn"
        title="Forward"
        disabled={!state.canGoForward}
        onClick={() => window.cwinmux.browserNavigate({ surfaceId, action: "forward" })}
      >
        ›
      </button>
      <button
        type="button"
        className="browser-nav-btn"
        title={state.loading ? "Stop" : "Reload"}
        onClick={() =>
          window.cwinmux.browserNavigate({
            surfaceId,
            action: state.loading ? "stop" : "reload",
          })
        }
      >
        {state.loading ? "✕" : "↻"}
      </button>
      <span className="browser-favicon" aria-hidden>
        {state.favicon ? (
          <img src={state.favicon} alt="" width={14} height={14} />
        ) : state.secure ? (
          "🔒"
        ) : (
          "🌐"
        )}
      </span>
      <input
        className="browser-omnibar"
        type="text"
        value={draft}
        spellCheck={false}
        autoCapitalize="off"
        autoCorrect="off"
        placeholder="Enter a URL"
        aria-label="Address"
        onFocus={() => {
          editingRef.current = true;
        }}
        onBlur={() => {
          editingRef.current = false;
          setDraft(state.url);
        }}
        onChange={(e) => setDraft(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter") {
            e.preventDefault();
            submit();
          } else if (e.key === "Escape") {
            e.preventDefault();
            setDraft(state.url);
            editingRef.current = false;
            (e.target as HTMLInputElement).blur();
          }
        }}
      />
      <span className="browser-title" title={state.title} data-testid="browser-title">
        {state.title}
      </span>
    </div>
  );
}

export const BrowserChrome = memo(BrowserChromeImpl);
