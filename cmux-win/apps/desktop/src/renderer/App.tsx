import { useCallback, useEffect, useRef, useState } from "react";
import { Titlebar } from "./Titlebar";
import { Sidebar } from "./Sidebar";
import { WorkspaceView } from "./WorkspaceView";
import { CommandPalette } from "./CommandPalette";
import { NotificationPanel } from "./NotificationPanel";
import { RightSidebar } from "./RightSidebar";
import { DianaStatusBar } from "./DianaStatusBar";
import { WorkspaceToolbar } from "./WorkspaceToolbar";
import { DianaDialogs } from "./DianaDialogs";
import { useDianaStore } from "./diana-state";
import { useWorkspaceStore } from "./store/workspaceStore";
import { ChevronIcon } from "./icons";
import { installDockConfig } from "./store/rightSidebarStore";
import { installFileExplorer } from "./store/fileExplorerStore";
import { installFeed } from "./store/feedStore";
import { installNotifications } from "./store/notificationStore";
import { installMetadata } from "./store/metadataStore";
import { installShellCatalog } from "./store/shellCatalogStore";
import { installAgentState } from "./store/agentStore";
import { installSessionAutosave } from "./session-restore";
import { installPanelCompositor } from "./panel-compositor";
import { installConfig } from "./store/configStore";
import { installWindowKeybindings } from "./keybindings/dispatch";
import { setTerminalTheme } from "./terminal-instance";
import { ActivityTracker } from "./project-activity";
import "./test-hook";
import type { ThemePayload } from "../shared/ipc";

/** Apply the theme's CSS custom properties to :root. */
function applyCssVars(vars: Record<string, string>): void {
  const root = document.documentElement;
  for (const [name, value] of Object.entries(vars)) {
    root.style.setProperty(name, value);
  }
}

export function App() {
  const [theme, setTheme] = useState<ThemePayload | null>(null);
  const error = useDianaStore((s) => s.error);

  const workspaces = useWorkspaceStore((s) => s.workspaces);
  const activeId = useWorkspaceStore((s) => s.activeWorkspaceId);
  const sidebarCollapsed = useWorkspaceStore((s) => s.sidebarCollapsed);
  const sidebarWidth = useWorkspaceStore((s) => s.sidebarWidth);
  const setSidebarWidth = useWorkspaceStore((s) => s.setSidebarWidth);
  const setSurfaceTitle = useWorkspaceStore((s) => s.setSurfaceTitle);

  useEffect(() => {
    const narrow = window.matchMedia("(max-width: 560px)");
    let previousSidebar: boolean | null = null;
    const adapt = () => {
      const store = useWorkspaceStore.getState();
      if (narrow.matches) {
        previousSidebar ??= store.sidebarCollapsed;
        store.setSidebarCollapsed(true);
        const active = store.workspaces.find((workspace) => workspace.id === store.activeWorkspaceId);
        if (active) useDianaStore.getState().setZoom(active.focusedSurfaceId);
      } else if (previousSidebar !== null) {
        store.setSidebarCollapsed(previousSidebar);
        useDianaStore.getState().setZoom(null);
        previousSidebar = null;
      }
    };
    adapt();
    narrow.addEventListener("change", adapt);
    return () => narrow.removeEventListener("change", adapt);
  }, []);

  // M7: config mirror — pane border CSS vars + rebuild the keyboard resolver
  // from cmux.json shortcuts on every reload. Installed before keybindings so
  // the first resolver rebuild sees the user's bindings.
  useEffect(() => installConfig(), []);

  // Single keyboard dispatch layer for non-terminal focus (terminals route
  // through the same matchChord/dispatch from their custom key handler).
  useEffect(() => installWindowKeybindings(), []);

  // M3a: notification bridge — mirror main's state machine into the renderer
  // store and push the focus picture back to main.
  useEffect(() => installNotifications(), []);

  // M3b: sidebar metadata bridge — mirror main's per-workspace git/PR/ports.
  useEffect(() => installMetadata(), []);

  // M4: WSL2 shell catalog — populate the "+"/palette shell picker at boot.
  useEffect(() => installShellCatalog(), []);

  // M5: agent-state bridge — mirror main's per-surface agent status into the
  // renderer store (drives the sidebar agent line + per-pane status dot).
  useEffect(() => installAgentState(), []);

  // M6: panel compositor — report browser/markdown/diff pane rects + which
  // workspace is visible to main, which positions the native WebContentsViews.
  useEffect(() => installPanelCompositor(), []);

  // M9: right-sidebar Dock config + feed ring mirror.
  useEffect(() => installDockConfig(), []);
  useEffect(() => installFeed(), []);

  // M9: file-explorer root follows the active workspace's focused surface cwd.
  useEffect(() => {
    const activeRoot = (): string | null => {
      const s = useWorkspaceStore.getState();
      const ws = s.workspaces.find((w) => w.id === s.activeWorkspaceId);
      return ws ? s.surfaces[ws.focusedSurfaceId]?.cwd ?? null : null;
    };
    return installFileExplorer(activeRoot, (cb) => useWorkspaceStore.subscribe(cb));
  }, []);

  // M3b: session autosave — debounced layout snapshots + a slower scrollback
  // capture cadence + a pagehide flush (restore hydration happens pre-render
  // in main.tsx, before this component mounts).
  useEffect(() => installSessionAutosave(), []);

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
    // Terminals live in the instance cache, not the React tree; push the
    // xterm theme straight to it (applies live to every open terminal).
    setTerminalTheme(theme?.xtermTheme ?? null);
  }, [theme]);

  // OSC 0/2 titles route to the owning surface (keyed by surfaceId); the
  // workspace title follows its focused surface. OSC notifications now drive
  // the main-process state machine (rings/panel/badges/toasts) via the
  // notification bridge above — the renderer no longer handles them directly.
  useEffect(() => {
    const offTitle = window.cwinmux.onTitle((e) => setSurfaceTitle(e.surfaceId, e.title));
    return () => {
      offTitle();
    };
  }, [setSurfaceTitle]);

  // Sidebar resize drag (pointer-based; width persisted in the store).
  const resizingRef = useRef(false);
  const onResizeDown = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      e.preventDefault();
      const el = e.currentTarget;
      el.setPointerCapture(e.pointerId);
      resizingRef.current = true;
      document.body.classList.add("resizing-sidebar");
      const move = (ev: PointerEvent): void => {
        if (!resizingRef.current) return;
        setSidebarWidth(ev.clientX);
      };
      const up = (ev: PointerEvent): void => {
        resizingRef.current = false;
        document.body.classList.remove("resizing-sidebar");
        el.releasePointerCapture(ev.pointerId);
        el.removeEventListener("pointermove", move);
        el.removeEventListener("pointerup", up);
      };
      el.addEventListener("pointermove", move);
      el.addEventListener("pointerup", up);
    },
    [setSidebarWidth],
  );

  return (
    <div className="app">
      <ActivityTracker />
      <Titlebar />
      <WorkspaceToolbar />
      {error && <div className="diana-error" role="alert">{error}<button type="button" onClick={() => useDianaStore.getState().setError(null)}>ปิด</button></div>}
      <div className="app-body">
        {!sidebarCollapsed && (
          <>
            <div className="sidebar-slot" style={{ width: sidebarWidth }}>
              <Sidebar />
            </div>
            <div
              className="sidebar-resizer"
              onPointerDown={onResizeDown}
              role="separator"
              aria-orientation="vertical"
            >
              <button type="button" className="sidebar-edge-btn" aria-label="ซ่อนแถบด้านซ้าย" title="ซ่อนแถบด้านซ้าย (Ctrl+B)"
                onPointerDown={(event) => event.stopPropagation()} onClick={() => useWorkspaceStore.getState().setSidebarCollapsed(true)}>
                <ChevronIcon size={11} />
              </button>
            </div>
          </>
        )}
        {sidebarCollapsed && (
          <button type="button" className="sidebar-reveal" aria-label="แสดงแถบด้านซ้าย" title="แสดงแถบด้านซ้าย (Ctrl+B)"
            onClick={() => useWorkspaceStore.getState().setSidebarCollapsed(false)}>
            <ChevronIcon size={11} />
          </button>
        )}
        <main className="main-area">
          {workspaces.map((ws) => (
            <WorkspaceView
              key={ws.id}
              workspaceId={ws.id}
              tree={ws.tree}
              focusedSurfaceId={ws.focusedSurfaceId}
              active={ws.id === activeId}
              layoutMode={ws.layoutMode}
              canvasPanes={ws.canvasPanes}
            />
          ))}
        </main>
        <RightSidebar />
      </div>
      <DianaStatusBar />
      <CommandPalette />
      <NotificationPanel />
      <DianaDialogs />
    </div>
  );
}
