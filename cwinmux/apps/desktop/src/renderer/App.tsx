import { useCallback, useEffect, useMemo, useState } from "react";
import { Titlebar } from "./Titlebar";
import { TerminalPane } from "./TerminalPane";
import type { RendererSpawnSpec, ThemePayload } from "../shared/ipc";

type PaneSpec = Omit<RendererSpawnSpec, "surfaceId" | "cols" | "rows">;

/** Apply the theme's CSS custom properties to :root (titlebar, scrollbars,
 *  find bar and future chrome all read these vars). */
function applyCssVars(vars: Record<string, string>): void {
  const root = document.documentElement;
  for (const [name, value] of Object.entries(vars)) {
    root.style.setProperty(name, value);
  }
}

export function App() {
  const [pid, setPid] = useState<number | null>(null);
  const [title, setTitle] = useState<string | null>(null);
  const [theme, setTheme] = useState<ThemePayload | null>(null);

  // `auto`: main resolves the platform default shell (win32: Store-alias-safe
  // pwsh 7 → 5.1 → cmd; linux: $SHELL) and applies shell integration.
  const spec = useMemo<PaneSpec>(() => ({ shell: "auto" }), []);

  const onPid = useCallback((p: number) => setPid(p), []);

  // Theme engine: initial fetch + live pushes (OS scheme flips re-resolve).
  useEffect(() => {
    let alive = true;
    void window.cwinmux.getTheme().then((payload) => {
      if (alive) setTheme(payload);
    });
    const offTheme = window.cwinmux.onTheme((payload) => setTheme(payload));
    return () => {
      alive = false;
      offTheme();
    };
  }, []);

  useEffect(() => {
    if (theme) applyCssVars(theme.cssVars);
  }, [theme]);

  // OSC 0/2 titles land in the titlebar strip (single surface in M1, so no
  // per-surface filtering yet). Notifications just log — real UI is M3.
  useEffect(() => {
    const offTitle = window.cwinmux.onTitle((e) => setTitle(e.title));
    const offNotification = window.cwinmux.onNotification((e) => {
      console.log(
        `[cwinmux] notification (${e.source}): ${e.title ? `${e.title}: ` : ""}${e.body}`,
      );
    });
    return () => {
      offTitle();
      offNotification();
    };
  }, []);

  return (
    <div className="app">
      <Titlebar pid={pid} shell={spec.shell} title={title} />
      <TerminalPane spec={spec} onPid={onPid} theme={theme?.xtermTheme ?? null} />
    </div>
  );
}
