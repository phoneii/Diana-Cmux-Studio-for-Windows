/**
 * M6: panel compositor — the renderer half of native WebContentsView
 * compositing. The main process draws browser/markdown/diff panels as native
 * views layered over the web contents; the renderer is the source of truth for
 * WHERE each panel sits (its pane's content rect) and WHICH workspace is
 * visible. This module collects that geometry and pushes it to main.
 *
 * Perf contract (PLAN.md: no per-pixel IPC storms during divider drags):
 * every trigger — a store mutation (split, ratio drag, sidebar resize,
 * workspace switch), a panel content ResizeObserver, or a window resize — only
 * SCHEDULES a sync on the next animation frame. At most one `panel:sync` IPC
 * message is sent per frame, and an identical payload is dropped, so dragging a
 * divider coalesces to one message per painted frame regardless of pointer
 * event rate. The terminal keystroke path is untouched (panels have no PTY).
 */
import { useWorkspaceStore } from "./store/workspaceStore";
import { collectSurfaces } from "./store/tree";
import { getPanel } from "./panel-registry";
import { usePaletteStore } from "./palette-store";
import { useNotificationStore } from "./store/notificationStore";
import type { PanelKind, PanelSyncItem } from "../shared/ipc";

let frame = 0;
let lastPayload = "";

/**
 * Native WebContentsViews layer ABOVE the renderer web contents, so an opaque
 * browser view would cover the command palette / notification panel (both
 * rendered in the renderer). Mirror cmux's portal behavior: hide every panel
 * view while a full-window overlay is open.
 */
function overlaysOpen(): boolean {
  return usePaletteStore.getState().open || useNotificationStore.getState().panelOpen;
}

/** Build the current panel geometry snapshot from the store + registry. */
function buildItems(): PanelSyncItem[] {
  const s = useWorkspaceStore.getState();
  const suppressed = overlaysOpen();
  const items: PanelSyncItem[] = [];
  for (const ws of s.workspaces) {
    const visible = ws.id === s.activeWorkspaceId && !suppressed;
    for (const sid of collectSurfaces(ws.tree)) {
      const meta = s.surfaces[sid];
      if (!meta || meta.kind === "terminal") continue;
      const rect = getPanel(sid)?.getContentRect();
      if (!rect || rect.width <= 0 || rect.height <= 0) continue; // not laid out yet
      items.push({
        surfaceId: sid,
        kind: meta.kind as PanelKind,
        url: meta.url,
        filePath: meta.filePath,
        rect: {
          x: Math.round(rect.x),
          y: Math.round(rect.y),
          width: Math.round(rect.width),
          height: Math.round(rect.height),
        },
        visible,
      });
    }
  }
  return items;
}

function flush(): void {
  frame = 0;
  const items = buildItems();
  const payload = JSON.stringify(items);
  if (payload === lastPayload) return;
  lastPayload = payload;
  window.cwinmux.syncPanels(items);
}

/** Coalesce a panel-geometry sync to the next animation frame. */
export function scheduleSync(): void {
  if (frame !== 0) return;
  frame = requestAnimationFrame(flush);
}

/**
 * Install the compositor: store subscription (visibility/spec/removal) + a
 * window resize listener. Returns an unsubscribe (HMR hygiene). PanelPane also
 * calls scheduleSync directly from its own ResizeObserver so a pane resizing
 * without a store change (e.g. a sibling terminal reflow) still re-composites.
 */
export function installPanelCompositor(): () => void {
  const offStore = useWorkspaceStore.subscribe((state, prev) => {
    // Destroy views for panel surfaces that left the store.
    if (state.surfaces !== prev.surfaces) {
      for (const [id, meta] of Object.entries(prev.surfaces)) {
        if (meta.kind !== "terminal" && !(id in state.surfaces)) {
          window.cwinmux.destroyPanel(id);
        }
      }
    }
    scheduleSync();
  });

  const onResize = (): void => scheduleSync();
  window.addEventListener("resize", onResize);

  // Overlay open/close (palette, notification panel) toggles panel visibility.
  const offPalette = usePaletteStore.subscribe(scheduleSync);
  const offNotif = useNotificationStore.subscribe(scheduleSync);

  // Browser nav-state pushes carry the committed URL; mirror it into the store
  // so the address bar, session snapshot, and restore stay consistent.
  const offBrowser = window.cwinmux.onBrowserState((s) => {
    if (s.url) useWorkspaceStore.getState().setSurfaceUrl(s.surfaceId, s.url);
  });

  // Prime once so any restored panel surfaces get composited.
  scheduleSync();

  return () => {
    offStore();
    offPalette();
    offNotif();
    offBrowser();
    window.removeEventListener("resize", onResize);
    if (frame !== 0) {
      cancelAnimationFrame(frame);
      frame = 0;
    }
  };
}
