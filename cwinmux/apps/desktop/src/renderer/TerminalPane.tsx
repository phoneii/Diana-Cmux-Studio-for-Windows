import { useEffect, useRef } from "react";
import { Terminal } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import { WebglAddon } from "@xterm/addon-webgl";
import type { RendererSpawnSpec } from "../shared/ipc";

interface TerminalPaneProps {
  spec: Omit<RendererSpawnSpec, "surfaceId" | "cols" | "rows">;
  onPid: (pid: number) => void;
}

const THEME = {
  background: "#1e1e1e",
  foreground: "#d4d4d4",
  cursor: "#d4d4d4",
} as const;

/**
 * Single full-window terminal surface. Keystroke path is direct:
 * xterm.onData -> window.cwinmux.write -> IPC -> host.write (no store between).
 */
export function TerminalPane({ spec, onPid }: TerminalPaneProps) {
  const containerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    const term = new Terminal({
      theme: THEME,
      fontFamily: '"JetBrains Mono", "Cascadia Mono", Consolas, "DejaVu Sans Mono", monospace',
      fontSize: 13,
      cursorBlink: true,
      allowProposedApi: true,
      scrollback: 10000,
    });

    const fit = new FitAddon();
    term.loadAddon(fit);
    term.open(container);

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
      window.cwinmux.kill(surfaceId);
      term.dispose();
    };
  }, [spec, onPid]);

  return <div className="terminal-pane" ref={containerRef} />;
}
