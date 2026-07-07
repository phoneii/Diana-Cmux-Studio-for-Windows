import { memo, useCallback, useEffect, useRef, useState } from "react";
import { Terminal } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import { WebglAddon } from "@xterm/addon-webgl";
import { SearchAddon } from "@xterm/addon-search";
import { WebLinksAddon } from "@xterm/addon-web-links";
import { Unicode11Addon } from "@xterm/addon-unicode11";
import { SerializeAddon } from "@xterm/addon-serialize";
import type { XtermTheme } from "../shared/ipc";
import { FindBar } from "./FindBar";
import { registerPane, unregisterPane } from "./pane-registry";
import { matchChord, dispatch } from "./keybindings/dispatch";

export interface TerminalPaneProps {
  /** Stable surface id (`surface:<n>`) — one PTY per surface. */
  surfaceId: string;
  /** Whether this pane holds focus within its workspace (border styling). */
  focused: boolean;
  /** Resolved theme from main (null until the first payload arrives). */
  theme: XtermTheme | null;
  /** Reports the spawned PTY's pid + resolved shell/cwd to the store. */
  onSpawned: (surfaceId: string, runtime: { pid: number; shell: string; cwd: string }) => void;
  /** User focused this pane (click / xterm focus) — store should follow. */
  onFocusRequest: (surfaceId: string) => void;
}

/** Pre-theme fallback so the first paint isn't a white flash. */
const FALLBACK_THEME = {
  background: "#1e1e1e",
  foreground: "#d4d4d4",
  cursor: "#d4d4d4",
} as const;

/** Search-match decoration colors (overview ruler colors are required). */
const SEARCH_DECORATIONS = {
  matchBackground: "#3f638b",
  matchOverviewRuler: "#3f638b",
  activeMatchBackground: "#cdac08",
  activeMatchColorOverviewRuler: "#cdac08",
} as const;

/**
 * One terminal surface = one leaf in a workspace's split tree. The PTY spawns
 * on mount and is killed on unmount (surface close). The init effect keys on
 * `surfaceId` ONLY, so title/focus/sidebar changes never remount the terminal
 * (verified in e2e via stable pid). Keystroke path is direct:
 * xterm.onData -> window.cwinmux.write -> IPC -> host.write (no store between).
 *
 * Chords: Ctrl+F opens the per-pane find bar; every other registered chord is
 * routed through the single dispatch layer (which returns false to xterm so
 * the key never reaches the shell). Unregistered keys fall through to the PTY.
 */
function TerminalPaneImpl({
  surfaceId,
  focused,
  theme,
  onSpawned,
  onFocusRequest,
}: TerminalPaneProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const termRef = useRef<Terminal | null>(null);
  const searchRef = useRef<SearchAddon | null>(null);
  const pidRef = useRef<number | null>(null);
  const themeRef = useRef<XtermTheme | null>(theme);
  themeRef.current = theme;

  // Stable callbacks via refs so the init effect stays keyed on surfaceId only.
  const onSpawnedRef = useRef(onSpawned);
  onSpawnedRef.current = onSpawned;
  const onFocusRef = useRef(onFocusRequest);
  onFocusRef.current = onFocusRequest;

  const [findOpen, setFindOpen] = useState(false);
  const findOpenRef = useRef(false);
  findOpenRef.current = findOpen;
  const queryRef = useRef("");

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    const term = new Terminal({
      theme: themeRef.current ?? FALLBACK_THEME,
      fontFamily: '"JetBrains Mono", "Cascadia Mono", Consolas, "DejaVu Sans Mono", monospace',
      fontSize: 13,
      cursorBlink: true,
      allowProposedApi: true,
      scrollback: 10000,
    });
    termRef.current = term;

    const fit = new FitAddon();
    term.loadAddon(fit);

    const search = new SearchAddon();
    term.loadAddon(search);
    searchRef.current = search;

    term.loadAddon(
      new WebLinksAddon((event, uri) => {
        event.preventDefault();
        window.cwinmux.openExternal(uri);
      }),
    );

    term.loadAddon(new Unicode11Addon());
    term.unicode.activeVersion = "11";

    const serialize = new SerializeAddon();
    term.loadAddon(serialize);

    term.open(container);

    // Chord routing: Ctrl+F -> find bar; other chords -> single dispatch layer.
    term.attachCustomKeyEventHandler((ev) => {
      if (ev.type !== "keydown") return true;
      if (
        ev.ctrlKey &&
        !ev.shiftKey &&
        !ev.altKey &&
        !ev.metaKey &&
        (ev.key === "f" || ev.key === "F")
      ) {
        setFindOpen(true);
        return false;
      }
      const chord = matchChord(ev);
      if (chord && dispatch(chord)) return false; // handled — keep it off the PTY
      return true;
    });

    try {
      const webgl = new WebglAddon();
      webgl.onContextLoss(() => webgl.dispose());
      term.loadAddon(webgl);
    } catch (err) {
      console.warn("[cwinmux] WebGL addon unavailable, using default renderer:", err);
    }

    fit.fit();

    let disposed = false;

    registerPane(surfaceId, {
      getRect: () => containerRef.current?.getBoundingClientRect() ?? null,
      focus: () => term.focus(),
      serialize: () => serialize.serialize(),
      getPid: () => pidRef.current,
      findBarOpen: () => findOpenRef.current,
    });

    // Any focus landing inside this pane makes it the workspace's focused pane.
    const onFocusIn = (): void => onFocusRef.current(surfaceId);
    container.addEventListener("focusin", onFocusIn);
    const onMouseDown = (): void => onFocusRef.current(surfaceId);
    container.addEventListener("mousedown", onMouseDown);

    // Renderer -> host keystrokes (thin path).
    const dataSub = term.onData((d) => window.cwinmux.write(surfaceId, d));

    // Host -> renderer output/exit (filtered by surfaceId).
    const offData = window.cwinmux.onData((e) => {
      if (e.surfaceId === surfaceId) term.write(e.data);
    });
    const offExit = window.cwinmux.onExit((e) => {
      if (e.surfaceId === surfaceId) {
        term.write(`\r\n\x1b[90m[process exited with code ${e.exitCode}]\x1b[0m\r\n`);
      }
    });

    void window.cwinmux
      .spawn({ shell: "auto", surfaceId, cols: term.cols, rows: term.rows })
      .then(({ pid, shell, cwd }) => {
        if (disposed) {
          window.cwinmux.kill(surfaceId);
          return;
        }
        pidRef.current = pid;
        onSpawnedRef.current(surfaceId, { pid, shell, cwd });
        term.focus();
      })
      .catch((err) => {
        term.write(`\r\n\x1b[31m[spawn failed: ${String(err)}]\x1b[0m\r\n`);
      });

    const ro = new ResizeObserver(() => {
      fit.fit();
      window.cwinmux.resize(surfaceId, term.cols, term.rows);
    });
    ro.observe(container);

    return () => {
      disposed = true;
      ro.disconnect();
      container.removeEventListener("focusin", onFocusIn);
      container.removeEventListener("mousedown", onMouseDown);
      dataSub.dispose();
      offData();
      offExit();
      unregisterPane(surfaceId);
      window.cwinmux.kill(surfaceId);
      term.dispose();
      termRef.current = null;
      searchRef.current = null;
      pidRef.current = null;
    };
    // Intentionally keyed on surfaceId ONLY — see the doc comment above.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [surfaceId]);

  // Theme changes apply live; the terminal is NOT recreated.
  useEffect(() => {
    if (theme && termRef.current) termRef.current.options.theme = theme;
  }, [theme]);

  const doQuery = useCallback((q: string) => {
    queryRef.current = q;
    if (!q) {
      searchRef.current?.clearDecorations();
      return;
    }
    searchRef.current?.findNext(q, { incremental: true, decorations: SEARCH_DECORATIONS });
  }, []);

  const doNext = useCallback(() => {
    if (queryRef.current) {
      searchRef.current?.findNext(queryRef.current, { decorations: SEARCH_DECORATIONS });
    }
  }, []);

  const doPrev = useCallback(() => {
    if (queryRef.current) {
      searchRef.current?.findPrevious(queryRef.current, { decorations: SEARCH_DECORATIONS });
    }
  }, []);

  const doClose = useCallback(() => {
    setFindOpen(false);
    queryRef.current = "";
    searchRef.current?.clearDecorations();
    termRef.current?.focus();
  }, []);

  return (
    <div
      className={focused ? "terminal-pane focused" : "terminal-pane"}
      data-surface-id={surfaceId}
    >
      <div className="terminal-host" ref={containerRef} />
      {findOpen && (
        <FindBar onQuery={doQuery} onNext={doNext} onPrev={doPrev} onClose={doClose} />
      )}
    </div>
  );
}

/**
 * Memoized: with stable callbacks, a pane only re-renders when its own
 * `focused`/`theme` change — not when a sibling splits, a divider drags, or a
 * workspace title updates. Guards against xterm remount / typing latency.
 */
export const TerminalPane = memo(TerminalPaneImpl);
