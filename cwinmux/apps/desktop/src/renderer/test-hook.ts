/**
 * Renderer-side test hook (`window.cwinmuxTest`) for the e2e harness.
 *
 * The xterm WebGL renderer draws the buffer to a canvas, so e2e cannot assert
 * terminal content or geometry from the DOM. This hook exposes what tests need:
 * the live surface ids, each surface's serialized buffer + pid + pane rect, and
 * a serializable snapshot of the whole layout (workspaces + split trees +
 * focus). Reads from the workspace store and the pane registry — no component
 * plumbing required.
 */
import { useWorkspaceStore, workspaceTitle, windowIndex } from "./store/workspaceStore";
import type { TreeNode } from "./store/tree";
import { getPane, paneRect } from "./pane-registry";
import { usePaletteStore } from "./palette-store";
import { useNotificationStore } from "./store/notificationStore";
import { useMetadataStore } from "./store/metadataStore";
import { useAgentStore } from "./store/agentStore";
import { useConfigStore } from "./store/configStore";
import { flushSessionNow } from "./session-restore";
import type { AgentStateView, CwinmuxConfig, MetadataSnapshot, NotificationView } from "../shared/ipc";

export interface LayoutSnapshot {
  activeWorkspaceId: string;
  sidebarCollapsed: boolean;
  sidebarWidth: number;
  workspaces: Array<{
    id: string;
    title: string;
    focusedSurfaceId: string;
    tree: TreeNode;
  }>;
}

export interface PaneRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface CwinmuxTestApi {
  /** Surface ids across all workspaces. */
  surfaces: () => string[];
  serialize: (surfaceId: string) => string | null;
  findBarOpen: (surfaceId: string) => boolean;
  /** Live PTY pid for a surface (null until spawn resolves). */
  pid: (surfaceId: string) => number | null;
  /** Bounding rect of a pane's host element (screen coords). */
  paneRect: (surfaceId: string) => PaneRect | null;
  /** Serializable layout snapshot (workspaces + trees + focus). */
  layout: () => LayoutSnapshot;
  /** Focused surface of the active workspace. */
  focusedSurface: () => string | null;
  /** Whether the command palette overlay is open (M2p2). */
  paletteOpen: () => boolean;
  /** M3a: current notification view (mirror of main's state machine). */
  notifications: () => NotificationView;
  /** M3a: whether the notification panel is open. */
  notifPanelOpen: () => boolean;
  /** M3b: current metadata snapshot for a workspace (git/PR/ports/cwd). */
  metadata: (workspaceId: string) => MetadataSnapshot | null;
  /** M3b: force a full session snapshot (with scrollback) push to main now. */
  flushSession: () => void;
  /** M5: current agent-state view (per-surface + per-workspace status). */
  agentState: () => AgentStateView;
  /** M7: the renderer's mirror of the resolved cmux.json config (live-reloaded). */
  config: () => CwinmuxConfig;
  /** M8: this window's 0-based index (from the `?w=<index>` load query). */
  windowIndex: () => number;
}

const api: CwinmuxTestApi = {
  surfaces: () => {
    const out: string[] = [];
    for (const ws of useWorkspaceStore.getState().workspaces) {
      collect(ws.tree, out);
    }
    return out;
  },
  serialize: (surfaceId) => getPane(surfaceId)?.serialize() ?? null,
  findBarOpen: (surfaceId) => getPane(surfaceId)?.findBarOpen() ?? false,
  pid: (surfaceId) => getPane(surfaceId)?.getPid() ?? null,
  paneRect: (surfaceId) => {
    const r = paneRect(surfaceId);
    return r ? { x: r.x, y: r.y, width: r.width, height: r.height } : null;
  },
  layout: () => {
    const s = useWorkspaceStore.getState();
    return {
      activeWorkspaceId: s.activeWorkspaceId,
      sidebarCollapsed: s.sidebarCollapsed,
      sidebarWidth: s.sidebarWidth,
      workspaces: s.workspaces.map((ws) => ({
        id: ws.id,
        title: workspaceTitle(ws, s.surfaces),
        focusedSurfaceId: ws.focusedSurfaceId,
        tree: ws.tree,
      })),
    };
  },
  focusedSurface: () => {
    const s = useWorkspaceStore.getState();
    return s.workspaces.find((w) => w.id === s.activeWorkspaceId)?.focusedSurfaceId ?? null;
  },
  paletteOpen: () => usePaletteStore.getState().open,
  notifications: () => useNotificationStore.getState().view,
  notifPanelOpen: () => useNotificationStore.getState().panelOpen,
  metadata: (workspaceId) => useMetadataStore.getState().byWorkspace[workspaceId] ?? null,
  flushSession: () => flushSessionNow(),
  agentState: () => useAgentStore.getState().view,
  config: () => useConfigStore.getState().config,
  windowIndex: () => windowIndex(),
};

function collect(node: TreeNode, out: string[]): void {
  if (node.type === "leaf") out.push(node.surfaceId);
  else {
    collect(node.first, out);
    collect(node.second, out);
  }
}

declare global {
  interface Window {
    cwinmuxTest: CwinmuxTestApi;
  }
}

window.cwinmuxTest = api;
