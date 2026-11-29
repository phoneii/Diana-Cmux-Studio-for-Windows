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
import { useRightSidebarStore } from "./store/rightSidebarStore";
import { useFileExplorerStore, selectVisibleRows } from "./store/fileExplorerStore";
import { useFeedStore } from "./store/feedStore";
import { flushSessionNow } from "./session-restore";
import { getInstance } from "./terminal-instance";
import type {
  AgentStateView,
  CmuxWinConfig,
  FeedItem,
  MetadataSnapshot,
  NotificationView,
} from "../shared/ipc";
import type { CanvasPane } from "./store/workspaceStore";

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

export interface CmuxWinTestApi {
  terminalOptions: (surfaceId: string) => { fontSize: number; fontFamily: string; lineHeight: number; scrollback: number; cols: number; rows: number } | null;
  terminalLines: (surfaceId: string) => { text: string; wrapped: boolean }[];
  terminalBufferState: (surfaceId: string) => { length: number; baseY: number; viewportY: number; cursorX: number; cursorY: number; rows: number; cols: number } | null;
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
  config: () => CmuxWinConfig;
  /** M8: this window's 0-based index (from the `?w=<index>` load query). */
  windowIndex: () => number;
  // M9: right-sidebar Dock.
  rightSidebar: () => { visible: boolean; mode: string; panels: string[] };
  showRightSidebar: (mode?: string) => void;
  toggleRightSidebar: () => void;
  // M9: file explorer.
  fileExplorer: () => { root: string | null; rows: Array<{ path: string; name: string; isDir: boolean }> };
  setFileExplorerQuery: (q: string) => void;
  // M9: canvas layout (active workspace).
  canvas: () => { mode: string; panes: CanvasPane[] };
  toggleCanvas: () => void;
  // M9: feed ring (chronological, oldest-first).
  feed: () => FeedItem[];
  // M9 test helpers: build known layouts deterministically.
  newWorkspaceAt: (cwd: string) => void;
  splitFocused: (orientation: "horizontal" | "vertical") => void;
  /** Per-surface metadata (cwd/kind/shell) for layout round-trip assertions. */
  surfaceInfo: (surfaceId: string) => { cwd: string | null; kind: string; shell: string } | null;
  /** Surface ids per workspace id (ordered). */
  workspaceSurfaces: (workspaceId: string) => string[];
}

const api: CmuxWinTestApi = {
  terminalBufferState: (surfaceId) => {
    const terminal = getInstance(surfaceId)?.term;
    if (!terminal) return null;
    const buffer = terminal.buffer.active;
    return { length: buffer.length, baseY: buffer.baseY, viewportY: buffer.viewportY, cursorX: buffer.cursorX, cursorY: buffer.cursorY, rows: terminal.rows, cols: terminal.cols };
  },
  terminalOptions: (surfaceId) => {
    const terminal = getInstance(surfaceId)?.term;
    return terminal ? { fontSize: terminal.options.fontSize ?? 0, fontFamily: terminal.options.fontFamily ?? "", lineHeight: terminal.options.lineHeight ?? 1, scrollback: terminal.options.scrollback ?? 0, cols: terminal.cols, rows: terminal.rows } : null;
  },
  terminalLines: (surfaceId) => {
    const buffer = getInstance(surfaceId)?.term.buffer.active;
    if (!buffer) return [];
    return Array.from({ length: Math.min(200, buffer.length) }, (_, offset) => {
      const line = buffer.getLine(Math.max(0, buffer.length - 200) + offset);
      return { text: line?.translateToString(true) ?? "", wrapped: line?.isWrapped ?? false };
    });
  },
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

  rightSidebar: () => {
    const rs = useRightSidebarStore.getState();
    const activeId = useWorkspaceStore.getState().activeWorkspaceId;
    return { visible: rs.isVisible(activeId), mode: rs.mode, panels: rs.config.panels };
  },
  showRightSidebar: (mode) => {
    const activeId = useWorkspaceStore.getState().activeWorkspaceId;
    useRightSidebarStore.getState().showPanel(activeId, mode ?? useRightSidebarStore.getState().mode);
  },
  toggleRightSidebar: () => {
    const activeId = useWorkspaceStore.getState().activeWorkspaceId;
    useRightSidebarStore.getState().toggle(activeId);
  },

  fileExplorer: () => {
    const s = useFileExplorerStore.getState();
    const rows = selectVisibleRows(s).map((r) => ({ path: r.path, name: r.name, isDir: r.isDir }));
    return { root: s.root, rows };
  },
  setFileExplorerQuery: (q) => useFileExplorerStore.getState().setQuery(q),

  canvas: () => {
    const s = useWorkspaceStore.getState();
    const ws = s.workspaces.find((w) => w.id === s.activeWorkspaceId);
    return { mode: ws?.layoutMode ?? "splits", panes: ws?.canvasPanes ?? [] };
  },
  toggleCanvas: () => {
    const s = useWorkspaceStore.getState();
    s.toggleCanvas(s.activeWorkspaceId);
  },

  feed: () => useFeedStore.getState().items.slice(),
  newWorkspaceAt: (cwd) => useWorkspaceStore.getState().newWorkspace({ cwd }),
  splitFocused: (orientation) => void useWorkspaceStore.getState().splitSurface(orientation),
  surfaceInfo: (surfaceId) => {
    const meta = useWorkspaceStore.getState().surfaces[surfaceId];
    return meta ? { cwd: meta.cwd, kind: meta.kind, shell: meta.shell } : null;
  },
  workspaceSurfaces: (workspaceId) => {
    const ws = useWorkspaceStore.getState().workspaces.find((w) => w.id === workspaceId);
    if (!ws) return [];
    const out: string[] = [];
    collect(ws.tree, out);
    return out;
  },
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
    cwinmuxTest: CmuxWinTestApi;
  }
}

window.cwinmuxTest = api;
