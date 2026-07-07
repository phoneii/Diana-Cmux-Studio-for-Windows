import { useCallback, useEffect, useRef, useState } from "react";
import { Terminal } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import { WebglAddon } from "@xterm/addon-webgl";
import { SearchAddon } from "@xterm/addon-search";
import { WebLinksAddon } from "@xterm/addon-web-links";
import { Unicode11Addon } from "@xterm/addon-unicode11";
import { SerializeAddon } from "@xterm/addon-serialize";
import type { RendererSpawnSpec, XtermTheme } from "../shared/ipc";
import { FindBar } from "./FindBar";
import { registerSurface, unregisterSurface } from "./test-hook";

interface TerminalPaneProps {
  spec: Omit<RendererSpawnSpec, "surfaceId" | "cols" | "rows">;
  onPid: (pid: number) => void;
  /** Resolved theme from main (null until the first payload arrives). */
  theme: XtermTheme | null;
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
 * Single full-window terminal surface. Keystroke path is direct:
 * xterm.onData -> window.cwinmux.write -> IPC -> host.write (no store between).
 *
 * M1 addons: search (Ctrl+F find bar), web-links (OS browser via IPC),
 * unicode11, serialize (test hook / future session restore).
 */
export function TerminalPane({ spec, onPid, theme }: TerminalPaneProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const termRef = useRef<Terminal | null>(null);
  const searchRef = useRef<SearchAddon | null>(null);
  const themeRef = useRef<XtermTheme | null>(theme);
  themeRef.current = theme;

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

    // M1 addons.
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

    // Ctrl+F opens the find bar instead of sending \x06 to the shell.
    term.attachCustomKeyEventHandler((ev) => {
      if (
        ev.type === "keydown" &&
        ev.ctrlKey &&
        !ev.shiftKey &&
        !ev.altKey &&
        !ev.metaKey &&
        (ev.key === "f" || ev.key === "F")
      ) {
        setFindOpen(true);
        return false;
      }
      return true;
    });

    // Prefer WebGL; fall back to the default (canvas/DOM) renderer if the
    // context can't be created or is lost.
    try {
      const webgl = new WebglAddon();
      webgl.onContextLoss(() => webgl.dispose());
      term.loadAddon(webgl);
    } catch (err) {
      console.warn("[cwinmux] WebGL addon unavailable, using default renderer:", err);
    }

    fit.fit();

    const surfaceId = crypto.randomUUID();
    let disposed = false;

    registerSurface(surfaceId, {
      serialize: () => serialize.serialize(),
      findBarOpen: () => findOpenRef.current,
    });

    // Renderer -> host keystrokes (thin path).
    const dataSub = term.onData((d) => window.cwinmux.write(surfaceId, d));

    // Host -> renderer output/exit.
    const offData = window.cwinmux.onData((e) => {
      if (e.surfaceId === surfaceId) term.write(e.data);
    });
    const offExit = window.cwinmux.onExit((e) => {
      if (e.surfaceId === surfaceId) {
        term.write(`\r\n\x1b[90m[process exited with code ${e.exitCode}]\x1b[0m\r\n`);
      }
    });

    void window.cwinmux
      .spawn({ ...spec, surfaceId, cols: term.cols, rows: term.rows })
      .then(({ pid }) => {
        if (disposed) {
          window.cwinmux.kill(surfaceId);
          return;
        }
        onPid(pid);
        term.focus();
      })
      .catch((err) => {
        term.write(`\r\n\x1b[31m[spawn failed: ${String(err)}]\x1b[0m\r\n`);
      });

    // Fit on container resize, then push new dimensions to the PTY.
    const ro = new ResizeObserver(() => {
      fit.fit();
      window.cwinmux.resize(surfaceId, term.cols, term.rows);
    });
    ro.observe(container);

    return () => {
      disposed = true;
      ro.disconnect();
      dataSub.dispose();
      offData();
      offExit();
      unregisterSurface(surfaceId);
      window.cwinmux.kill(surfaceId);
      term.dispose();
      termRef.current = null;
      searchRef.current = null;
    };
  }, [spec, onPid]);

  // Theme changes (initial resolve + OS scheme flips) apply live; the
  // terminal is NOT recreated.
  useEffect(() => {
    if (theme && termRef.current) {
      termRef.current.options.theme = theme;
    }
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
    <div className="terminal-pane">
      <div className="terminal-host" ref={containerRef} />
      {findOpen && (
        <FindBar onQuery={doQuery} onNext={doNext} onPrev={doPrev} onClose={doClose} />
      )}
    </div>
  );
}
