/**
 * Workspace store — the single mutation path for cmux-win's layout state
 * (cmux shared-behavior policy: keyboard, sidebar clicks, CLI later, all go
 * through these actions, never through ad-hoc component state).
 *
 * State shape (all plain JSON, serializable for M3 session restore):
 *   - workspaces: ordered; id `workspace:<n>` monotonic
 *   - each workspace owns a split tree of surfaces (`surface:<n>`)
 *   - surfaces: global metadata map (title/shell/cwd/pid), keyed by surfaceId,
 *     so OSC title events (keyed by surfaceId) route in O(1)
 *   - activeWorkspaceId + per-workspace focusedSurfaceId
 *   - sidebar collapse + width (width persisted to localStorage)
 *
 * Perf: components subscribe via narrow selectors. Sidebar rows read value
 * snapshots (see selectSidebarRows) so an unrelated workspace's title change
 * does not invalidate every row; terminal panes never read this store.
 */
import { create } from "zustand";
import {
  type DropZone,
  type Orientation,
  type TreeNode,
  collectSurfaces,
  equalize,
  firstLeaf,
  leaf,
  movePane,
  removeLeaf,
  setRatio,
  splitLeaf,
  surfaceCount,
} from "./tree";
import type { SessionSnapshot } from "../../shared/ipc";
import { emitLifecycle } from "../events-emitter";
import type { DianaPane, DianaProfile } from "../../shared/diana";

/**
 * M6: a surface is no longer terminal-only. Terminal surfaces run a PTY;
 * browser/markdown/diff surfaces are native Electron WebContentsViews the main
 * process composites over the pane rect. The split tree stays kind-agnostic
 * (leaves are surface ids); the kind lives on the surface metadata record.
 */
export type SurfaceKind = "terminal" | "browser" | "markdown" | "diff";

export interface SurfaceMeta {
  diana?: DianaPane;
  /** Name the owner or an AI gave this pane (header + sidebar); unset = auto topic. */
  name?: string;
  profile?: DianaProfile;
  id: string;
  /**
   * M6: what this surface hosts. Terminal (PTY) by default; a browser pane, a
   * markdown viewer, or a diff viewer for the composited WebContentsView panels.
   */
  kind: SurfaceKind;
  /**
   * The shell this surface runs. Starts as the renderer's request ("auto" for a
   * plain new surface, or an explicit kind like "wsl"/"pwsh" from the shell
   * picker). For an "auto" surface the resolved concrete kind is written back on
   * spawn; an explicit request (notably "wsl") is preserved so the sidebar label
   * and session restore keep the distro identity even when the Linux dev loop
   * falls the spawn back to posix bash. Unused for non-terminal surfaces.
   */
  shell: string;
  /** WSL distro name when this is a WSL surface; null otherwise. */
  distro: string | null;
  cwd: string | null;
  pid: number | null;
  /** OSC 0/2 title (terminal) or the page/document title (browser/panels). */
  title: string | null;
  /**
   * M6 browser: the current committed URL (updated from main's nav-state push).
   * Persisted so a restored browser surface reloads the same page. null for
   * terminals.
   */
  url: string | null;
  /**
   * M6 markdown/diff: the file (markdown) or the git working directory (diff)
   * the panel renders. Persisted for restore. null for terminals/browsers.
   */
  filePath: string | null;
  /**
   * M5: transient command typed into the shell once, right after the PTY
   * spawns (e.g. `claude --resume <id>` for the resume flow). NOT persisted to
   * the session snapshot; consumed exactly once by the terminal instance.
   */
  initialInput: string | null;
}

/** Options for creating a new workspace/surface with a specific shell/kind. */
export interface NewWorkspaceOptions {
  diana?: DianaPane;
  profile?: DianaProfile;
  /** M6 surface kind ("terminal" default). */
  kind?: SurfaceKind;
  /** M6 browser initial URL. */
  url?: string;
  /** M6 markdown file / diff working directory. */
  filePath?: string;
  /** Shell request ("auto" default, or a native kind / "wsl"). */
  shell?: string;
  /** WSL distro name (when shell === "wsl"). */
  distro?: string;
  /** M5: working directory the surface spawns in (resume flow). */
  cwd?: string;
  /** M5: command typed into the shell once after spawn (resume flow). */
  initialInput?: string;
}

/**
 * M9 canvas layout: one floating pane's absolute rect (workspace-view relative,
 * CSS px). z-order = array index in `Workspace.canvasPanes` (back→front), so
 * bring-to-front just moves the entry to the end (cmux CanvasLayout semantics).
 */
export interface CanvasPane {
  surfaceId: string;
  x: number;
  y: number;
  width: number;
  height: number;
}

export type LayoutMode = "splits" | "canvas";

export interface Workspace {
  id: string;
  /** User rename overriding the auto (focused-surface) title; null = auto. */
  customTitle: string | null;
  tree: TreeNode;
  focusedSurfaceId: string;
  /** M9: tiled splits (default) or freeform canvas. */
  layoutMode: LayoutMode;
  /** M9: floating-pane rects in z-order; retained across a toggle back to splits. */
  canvasPanes: CanvasPane[];
}

/** A portable layout node for saved layouts (structural; no live surface ids). */
export interface LayoutSurfaceDef {
  diana?: DianaPane;
  kind: SurfaceKind;
  cwd?: string | null;
  shell?: string;
  distro?: string | null;
  url?: string | null;
  filePath?: string | null;
  focus?: boolean;
}
export type LayoutNode =
  | { type: "leaf"; surface: LayoutSurfaceDef }
  | { type: "split"; orientation: Orientation; ratio: number; first: LayoutNode; second: LayoutNode };

const SIDEBAR_WIDTH_KEY = "cwinmux.sidebarWidth";
const DEFAULT_SIDEBAR_WIDTH = 240; // cmux SessionPersistencePolicy.defaultSidebarWidth
export const MIN_SIDEBAR_WIDTH = 180;
export const MAX_SIDEBAR_WIDTH = 600; // cmux maximumSidebarWidth

function loadSidebarWidth(): number {
  try {
    const v = Number(localStorage.getItem(SIDEBAR_WIDTH_KEY));
    if (Number.isFinite(v) && v >= MIN_SIDEBAR_WIDTH && v <= MAX_SIDEBAR_WIDTH) return v;
  } catch {
    /* no localStorage (SSR/tests) */
  }
  return DEFAULT_SIDEBAR_WIDTH;
}

function persistSidebarWidth(w: number): void {
  try {
    localStorage.setItem(SIDEBAR_WIDTH_KEY, String(w));
  } catch {
    /* ignore */
  }
}

export interface WorkspaceStore {
  setSurfacePresentation: (surfaceId: string, presentation: DianaPane) => void;
  setSurfaceProfile: (surfaceId: string, profile: DianaProfile) => void;
  /** Rename a pane; "" or null goes back to the automatic topic name. */
  setSurfaceName: (surfaceId: string, name: string | null) => void;
  workspaces: Workspace[];
  activeWorkspaceId: string;
  surfaces: Record<string, SurfaceMeta>;
  sidebarCollapsed: boolean;
  sidebarWidth: number;

  // monotonic counters (kept in-state so restore can resume them)
  wsSeq: number;
  surfaceSeq: number;
  nodeSeq: number;

  // --- workspace lifecycle ---
  newWorkspace: (opts?: NewWorkspaceOptions) => void;
  closeWorkspace: (workspaceId: string) => void;
  selectWorkspace: (workspaceId: string) => void;
  selectWorkspaceByIndex: (index: number) => void;
  reorderWorkspace: (fromIndex: number, toIndex: number) => void;
  setCustomTitle: (workspaceId: string, title: string | null) => void;

  // --- splits / surfaces ---
  splitRight: (workspaceId?: string) => void;
  splitDown: (workspaceId?: string) => void;
  /**
   * M6: split the workspace's focused pane into a new surface of any kind and
   * focus it. Returns the new surface id (or null when the workspace is gone).
   * The single generic split path — splitRight/splitDown delegate here.
   */
  splitSurface: (
    orientation: Orientation,
    opts?: NewWorkspaceOptions,
    workspaceId?: string,
  ) => string | null;
  closeSurface: (surfaceId: string) => void;
  focusSurface: (workspaceId: string, surfaceId: string) => void;
  setRatio: (workspaceId: string, nodeId: string, ratio: number) => void;
  /** Drag a pane to another spot in its project (swap, beside a pane, or a full side). */
  movePane: (workspaceId: string, dragged: string, target: string | null, zone: DropZone) => void;
  equalizeSplits: (workspaceId?: string) => void;

  // --- M9 canvas layout ---
  /** Toggle a workspace between tiled splits and freeform canvas. Seeds canvas
   *  rects from the current pane rects on the first switch. */
  toggleCanvas: (workspaceId: string, seedRects?: Record<string, CanvasPane>) => void;
  setCanvasMode: (workspaceId: string, mode: LayoutMode, seedRects?: Record<string, CanvasPane>) => void;
  /** Commit a floating pane's new rect (called on drag/resize END, not during). */
  setCanvasPaneRect: (workspaceId: string, surfaceId: string, rect: Omit<CanvasPane, "surfaceId">) => void;
  /** Raise a pane to the front of the z-order (on focus / drag start). */
  bringCanvasPaneToFront: (workspaceId: string, surfaceId: string) => void;

  // --- M9 saved layouts ---
  /** Build a NEW workspace from a portable layout node; returns its id. */
  applyLayout: (layout: LayoutNode) => string | null;

  // --- surface runtime metadata (from TerminalPane / OSC) ---
  setSurfaceRuntime: (
    surfaceId: string,
    runtime: { pid: number; shell: string; cwd: string },
  ) => void;
  setSurfaceTitle: (surfaceId: string, title: string) => void;
  /** M6: update a browser surface's committed URL (nav-state push + restore). */
  setSurfaceUrl: (surfaceId: string, url: string) => void;

  // --- chrome ---
  toggleSidebar: () => void;
  setSidebarCollapsed: (collapsed: boolean) => void;
  setSidebarWidth: (width: number) => void;

  // --- session restore (M3b) ---
  /**
   * Replace the entire layout from a restored session snapshot. Single
   * mutation path (respects the store's shared-behavior rule) so the restore
   * flow does not poke fields ad hoc. Called once at boot BEFORE render, so no
   * terminal instances exist yet and none are double-spawned.
   */
  hydrate: (snapshot: SessionSnapshot) => void;
}

/** Auto title for a workspace: custom rename, else focused surface's OSC title. */
export function workspaceTitle(ws: Workspace, surfaces: Record<string, SurfaceMeta>): string {
  if (ws.customTitle && ws.customTitle.trim()) return ws.customTitle;
  const t = surfaces[ws.focusedSurfaceId]?.title;
  if (t && t.trim()) return t;
  return "Terminal";
}

/** Stride between windows' id ranges. Large enough that no session outgrows it. */
const WINDOW_ID_STRIDE = 1_000_000;

/** This window's index (0-based) from the `?w=<index>` load query. */
export function windowIndex(): number {
  if (typeof location === "undefined") return 0;
  const raw = new URLSearchParams(location.search).get("w");
  const n = raw !== null ? Number.parseInt(raw, 10) : 0;
  return Number.isFinite(n) && n > 0 ? n : 0;
}

/** Id-sequence base for this window (index * stride). */
function windowIdSeedBase(): number {
  return windowIndex() * WINDOW_ID_STRIDE;
}

export const useWorkspaceStore = create<WorkspaceStore>((set, get) => {
  /** Allocate a fresh surface id + register empty metadata. Mutates draft maps. */
  function makeSurface(
    surfaces: Record<string, SurfaceMeta>,
    seq: number,
    opts?: NewWorkspaceOptions,
  ): { id: string; nextSeq: number } {
    const id = `surface:${seq}`;
    surfaces[id] = {
      ...(opts?.diana ? { diana: opts.diana } : {}),
      ...(opts?.profile ? { profile: opts.profile } : {}),
      id,
      kind: opts?.kind ?? "terminal",
      shell: opts?.shell ?? "auto",
      distro: opts?.distro ?? null,
      cwd: opts?.cwd ?? null,
      pid: null,
      title: null,
      url: opts?.url ?? null,
      filePath: opts?.filePath ?? null,
      initialInput: opts?.initialInput ?? null,
    };
    return { id, nextSeq: seq + 1 };
  }

  type SeqState = Pick<WorkspaceStore, "surfaces" | "surfaceSeq" | "wsSeq" | "nodeSeq">;

  function makeWorkspace(
    state: SeqState,
    opts?: NewWorkspaceOptions,
  ): {
    workspace: Workspace;
    surfaces: Record<string, SurfaceMeta>;
    wsSeq: number;
    surfaceSeq: number;
    nodeSeq: number;
  } {
    const surfaces = { ...state.surfaces };
    const { id: surfaceId, nextSeq } = makeSurface(surfaces, state.surfaceSeq, opts);
    const wsId = `workspace:${state.wsSeq}`;
    const workspace: Workspace = {
      id: wsId,
      customTitle: null,
      tree: leaf(`node:${state.nodeSeq}`, surfaceId),
      focusedSurfaceId: surfaceId,
      layoutMode: "splits",
      canvasPanes: [],
    };
    return {
      workspace,
      surfaces,
      wsSeq: state.wsSeq + 1,
      surfaceSeq: nextSeq,
      nodeSeq: state.nodeSeq + 1,
    };
  }

  function doSplit(
    workspaceId: string | undefined,
    orientation: Orientation,
    opts?: NewWorkspaceOptions,
  ): string | null {
    const state = get();
    const wsId = workspaceId ?? state.activeWorkspaceId;
    const ws = state.workspaces.find((w) => w.id === wsId);
    if (!ws) return null;
    const surfaces = { ...state.surfaces };
    const { id: newSurfaceId, nextSeq } = makeSurface(surfaces, state.surfaceSeq, opts);
    const nodeId = `node:${state.nodeSeq}`;
    const tree = splitLeaf(ws.tree, ws.focusedSurfaceId, orientation, nodeId, newSurfaceId);
    set({
      surfaces,
      surfaceSeq: nextSeq,
      nodeSeq: state.nodeSeq + 1,
      workspaces: state.workspaces.map((w) =>
        w.id === wsId ? { ...w, tree, focusedSurfaceId: newSurfaceId } : w,
      ),
    });
    emitLifecycle("surface.created", "surface", {
      workspaceId: wsId,
      surfaceId: newSurfaceId,
      payload: { kind: opts?.kind ?? "terminal" },
    });
    emitLifecycle("surface.focused", "surface", { workspaceId: wsId, surfaceId: newSurfaceId });
    return newSurfaceId;
  }

  // M8 multi-window: each window's renderer is its own store, but all windows
  // share ONE main-process SessionHost keyed by surface id. Seed this window's
  // id counters from a per-window base (windowIndex * stride, read from the
  // `?w=<index>` query the WindowManager loads the renderer with) so ids stay
  // globally unique across windows and never collide in the PTY host. Window 0
  // keeps base 0 → ids start at 1 (backward compatible / single-window).
  const base = windowIdSeedBase();
  const seed = makeWorkspace({
    surfaces: {},
    surfaceSeq: base + 1,
    wsSeq: base + 1,
    nodeSeq: base + 1,
  });

  return {
    setSurfaceProfile: (surfaceId, profile) => {
      const surface = get().surfaces[surfaceId];
      if (surface) set({ surfaces: { ...get().surfaces, [surfaceId]: { ...surface, profile } } });
    },
    setSurfaceName: (surfaceId, name) => {
      const surface = get().surfaces[surfaceId];
      if (!surface) return;
      const { name: _old, ...rest } = surface;
      const next: SurfaceMeta = name && name.trim() ? { ...rest, name: name.trim() } : rest;
      set({ surfaces: { ...get().surfaces, [surfaceId]: next } });
    },
    setSurfacePresentation: (surfaceId, presentation) => {
      const surface = get().surfaces[surfaceId];
      if (surface) set({ surfaces: { ...get().surfaces, [surfaceId]: { ...surface, diana: presentation } } });
    },
    workspaces: [seed.workspace],
    activeWorkspaceId: seed.workspace.id,
    surfaces: seed.surfaces,
    sidebarCollapsed: false,
    sidebarWidth: loadSidebarWidth(),
    wsSeq: seed.wsSeq,
    surfaceSeq: seed.surfaceSeq,
    nodeSeq: seed.nodeSeq,

    newWorkspace: (opts) => {
      const state = get();
      const made = makeWorkspace(state, opts);
      set({
        workspaces: [...state.workspaces, made.workspace],
        activeWorkspaceId: made.workspace.id,
        surfaces: made.surfaces,
        wsSeq: made.wsSeq,
        surfaceSeq: made.surfaceSeq,
        nodeSeq: made.nodeSeq,
      });
      emitLifecycle("workspace.created", "workspace", {
        workspaceId: made.workspace.id,
        payload: {
          index: state.workspaces.length,
          kind: opts?.kind ?? "terminal",
          workspace_count: state.workspaces.length + 1,
        },
      });
      emitLifecycle("workspace.selected", "workspace", {
        workspaceId: made.workspace.id,
        payload: { previous_workspace_id: state.activeWorkspaceId },
      });
    },

    closeWorkspace: (workspaceId) => {
      const state = get();
      const idx = state.workspaces.findIndex((w) => w.id === workspaceId);
      if (idx < 0) return;
      const ws = state.workspaces[idx];
      if (!ws) return;

      // Drop this workspace's surface metadata.
      const surfaces = { ...state.surfaces };
      for (const sid of collectSurfaces(ws.tree)) delete surfaces[sid];

      const remaining = state.workspaces.filter((w) => w.id !== workspaceId);

      // There must always be at least one workspace.
      if (remaining.length === 0) {
        const made = makeWorkspace({ ...state, surfaces });
        set({
          workspaces: [made.workspace],
          activeWorkspaceId: made.workspace.id,
          surfaces: made.surfaces,
          wsSeq: made.wsSeq,
          surfaceSeq: made.surfaceSeq,
          nodeSeq: made.nodeSeq,
        });
        return;
      }

      let active = state.activeWorkspaceId;
      if (active === workspaceId) {
        // Focus the neighbor (previous, else next).
        const neighbor = remaining[Math.min(idx, remaining.length - 1)] ?? remaining[0];
        if (neighbor) active = neighbor.id;
      }
      set({ workspaces: remaining, activeWorkspaceId: active, surfaces });
      emitLifecycle("workspace.closed", "workspace", {
        workspaceId,
        payload: { workspace_count: remaining.length },
      });
      if (active !== state.activeWorkspaceId) {
        emitLifecycle("workspace.selected", "workspace", {
          workspaceId: active,
          payload: { previous_workspace_id: state.activeWorkspaceId },
        });
      }
    },

    selectWorkspace: (workspaceId) => {
      const prev = get().activeWorkspaceId;
      if (prev !== workspaceId && get().workspaces.some((w) => w.id === workspaceId)) {
        set({ activeWorkspaceId: workspaceId });
        emitLifecycle("workspace.selected", "workspace", {
          workspaceId,
          payload: { previous_workspace_id: prev },
        });
      }
    },

    selectWorkspaceByIndex: (index) => {
      const prev = get().activeWorkspaceId;
      const ws = get().workspaces[index];
      if (ws && ws.id !== prev) {
        set({ activeWorkspaceId: ws.id });
        emitLifecycle("workspace.selected", "workspace", {
          workspaceId: ws.id,
          payload: { previous_workspace_id: prev, index },
        });
      }
    },

    reorderWorkspace: (fromIndex, toIndex) => {
      const state = get();
      const list = [...state.workspaces];
      if (
        fromIndex < 0 ||
        fromIndex >= list.length ||
        toIndex < 0 ||
        toIndex >= list.length ||
        fromIndex === toIndex
      ) {
        return;
      }
      const [moved] = list.splice(fromIndex, 1);
      if (!moved) return;
      list.splice(toIndex, 0, moved);
      set({ workspaces: list });
    },

    setCustomTitle: (workspaceId, title) => {
      set({
        workspaces: get().workspaces.map((w) =>
          w.id === workspaceId ? { ...w, customTitle: title } : w,
        ),
      });
    },

    splitRight: (workspaceId) => void doSplit(workspaceId, "horizontal"),
    splitDown: (workspaceId) => void doSplit(workspaceId, "vertical"),
    splitSurface: (orientation, opts, workspaceId) => doSplit(workspaceId, orientation, opts),

    closeSurface: (surfaceId) => {
      const state = get();
      const ws = state.workspaces.find((w) => collectSurfaces(w.tree).includes(surfaceId));
      if (!ws) return;

      const { tree, focus } = removeLeaf(ws.tree, surfaceId);
      if (tree === null) {
        // Last pane in the workspace -> close the workspace.
        get().closeWorkspace(ws.id);
        return;
      }
      const surfaces = { ...state.surfaces };
      delete surfaces[surfaceId];
      set({
        surfaces,
        workspaces: state.workspaces.map((w) =>
          w.id === ws.id
            ? { ...w, tree, focusedSurfaceId: focus ?? w.focusedSurfaceId }
            : w,
        ),
      });
      emitLifecycle("surface.closed", "surface", { workspaceId: ws.id, surfaceId });
    },

    focusSurface: (workspaceId, surfaceId) => {
      const ws = get().workspaces.find((w) => w.id === workspaceId);
      if (ws && ws.focusedSurfaceId === surfaceId) return;
      set({
        workspaces: get().workspaces.map((w) =>
          w.id === workspaceId ? { ...w, focusedSurfaceId: surfaceId } : w,
        ),
      });
      emitLifecycle("surface.focused", "surface", { workspaceId, surfaceId });
    },

    movePane: (workspaceId, dragged, target, zone) => {
      const state = get();
      const ws = state.workspaces.find((w) => w.id === workspaceId);
      if (!ws) return;
      const tree = movePane(ws.tree, dragged, target, zone, `node:${state.nodeSeq}`);
      if (tree === ws.tree) return;
      set({
        workspaces: state.workspaces.map((w) => (w.id === workspaceId ? { ...w, tree, focusedSurfaceId: dragged } : w)),
        nodeSeq: state.nodeSeq + 1,
      });
    },

    setRatio: (workspaceId, nodeId, ratio) => {
      set({
        workspaces: get().workspaces.map((w) =>
          w.id === workspaceId ? { ...w, tree: setRatio(w.tree, nodeId, ratio) } : w,
        ),
      });
    },

    equalizeSplits: (workspaceId) => {
      const wsId = workspaceId ?? get().activeWorkspaceId;
      set({
        workspaces: get().workspaces.map((w) =>
          w.id === wsId ? { ...w, tree: equalize(w.tree) } : w,
        ),
      });
    },

    // --- M9 canvas layout ---
    setCanvasMode: (workspaceId, mode, seedRects) => {
      set({
        workspaces: get().workspaces.map((w) => {
          if (w.id !== workspaceId) return w;
          if (w.layoutMode === mode) return w;
          let canvasPanes = w.canvasPanes;
          if (mode === "canvas") {
            // Seed positions from the live pane rects on the first switch (cmux
            // seedFromSplitFrames): keep existing entries, add any missing pane
            // with its measured rect (cascade fallback when unmeasured).
            const surfaces = collectSurfaces(w.tree);
            const existing = new Map(w.canvasPanes.map((p) => [p.surfaceId, p]));
            const next: CanvasPane[] = [];
            let cascade = 0;
            for (const sid of surfaces) {
              const prior = existing.get(sid);
              const seed = seedRects?.[sid];
              if (prior) next.push(prior);
              else if (seed) next.push({ ...seed, surfaceId: sid });
              else {
                next.push({ surfaceId: sid, x: 40 + cascade * 28, y: 40 + cascade * 28, width: 480, height: 320 });
                cascade += 1;
              }
            }
            canvasPanes = next;
          }
          return { ...w, layoutMode: mode, canvasPanes };
        }),
      });
      emitLifecycle("workspace.layoutMode.changed", "workspace", {
        workspaceId,
        payload: { mode },
      });
    },

    toggleCanvas: (workspaceId, seedRects) => {
      const ws = get().workspaces.find((w) => w.id === workspaceId);
      if (!ws) return;
      get().setCanvasMode(workspaceId, ws.layoutMode === "canvas" ? "splits" : "canvas", seedRects);
    },

    setCanvasPaneRect: (workspaceId, surfaceId, rect) => {
      set({
        workspaces: get().workspaces.map((w) => {
          if (w.id !== workspaceId) return w;
          const canvasPanes = w.canvasPanes.map((p) =>
            p.surfaceId === surfaceId ? { ...p, ...rect } : p,
          );
          return { ...w, canvasPanes };
        }),
      });
    },

    bringCanvasPaneToFront: (workspaceId, surfaceId) => {
      set({
        workspaces: get().workspaces.map((w) => {
          if (w.id !== workspaceId) return w;
          const idx = w.canvasPanes.findIndex((p) => p.surfaceId === surfaceId);
          if (idx < 0 || idx === w.canvasPanes.length - 1) return w;
          const canvasPanes = [...w.canvasPanes];
          const [moved] = canvasPanes.splice(idx, 1);
          if (moved) canvasPanes.push(moved);
          return { ...w, canvasPanes };
        }),
      });
    },

    // --- M9 saved layouts ---
    applyLayout: (layout) => {
      const state = get();
      const surfaces = { ...state.surfaces };
      let surfaceSeq = state.surfaceSeq;
      let nodeSeq = state.nodeSeq;
      let focusTarget: string | null = null;

      const build = (node: LayoutNode): TreeNode => {
        if (node.type === "leaf") {
          const id = `surface:${surfaceSeq}`;
          surfaceSeq += 1;
          const def = node.surface;
          surfaces[id] = {
            ...(def.diana ? { diana: def.diana } : {}),
            id,
            kind: def.kind ?? "terminal",
            shell: def.shell ?? "auto",
            distro: def.distro ?? null,
            cwd: def.cwd ?? null,
            pid: null,
            title: null,
            url: def.url ?? null,
            filePath: def.filePath ?? null,
            initialInput: null,
          };
          if (def.focus && focusTarget === null) focusTarget = id;
          const nodeId = `node:${nodeSeq}`;
          nodeSeq += 1;
          return leaf(nodeId, id);
        }
        const first = build(node.first);
        const second = build(node.second);
        const nodeId = `node:${nodeSeq}`;
        nodeSeq += 1;
        return {
          type: "split",
          id: nodeId,
          orientation: node.orientation,
          ratio: Math.max(0.1, Math.min(0.9, node.ratio)),
          first,
          second,
        };
      };

      const tree = build(layout);
      const wsId = `workspace:${state.wsSeq}`;
      const workspace: Workspace = {
        id: wsId,
        customTitle: null,
        tree,
        focusedSurfaceId: focusTarget ?? firstLeaf(tree).surfaceId,
        layoutMode: "splits",
        canvasPanes: [],
      };
      set({
        workspaces: [...state.workspaces, workspace],
        activeWorkspaceId: wsId,
        surfaces,
        wsSeq: state.wsSeq + 1,
        surfaceSeq,
        nodeSeq,
      });
      emitLifecycle("workspace.created", "workspace", {
        workspaceId: wsId,
        payload: { source: "saved-layout", workspace_count: state.workspaces.length + 1 },
      });
      emitLifecycle("workspace.selected", "workspace", {
        workspaceId: wsId,
        payload: { previous_workspace_id: state.activeWorkspaceId },
      });
      return wsId;
    },

    setSurfaceRuntime: (surfaceId, runtime) => {
      const state = get();
      const meta = state.surfaces[surfaceId];
      if (!meta) return;
      // Only adopt the resolved shell kind for an "auto" surface. An explicit
      // request (e.g. "wsl") is preserved so the sidebar/session keep the
      // distro identity even though a Linux-dev spawn falls back to posix bash.
      const shell = meta.shell === "auto" ? runtime.shell : meta.shell;
      set({
        surfaces: {
          ...state.surfaces,
          [surfaceId]: { ...meta, pid: runtime.pid, shell, cwd: runtime.cwd },
        },
      });
    },

    setSurfaceTitle: (surfaceId, title) => {
      const state = get();
      const meta = state.surfaces[surfaceId];
      if (!meta || meta.title === title) return;
      set({ surfaces: { ...state.surfaces, [surfaceId]: { ...meta, title } } });
    },

    setSurfaceUrl: (surfaceId, url) => {
      const state = get();
      const meta = state.surfaces[surfaceId];
      if (!meta || meta.url === url) return;
      set({ surfaces: { ...state.surfaces, [surfaceId]: { ...meta, url } } });
    },

    toggleSidebar: () => set({ sidebarCollapsed: !get().sidebarCollapsed }),
    setSidebarCollapsed: (collapsed) => set({ sidebarCollapsed: collapsed }),
    setSidebarWidth: (width) => {
      const w = Math.max(MIN_SIDEBAR_WIDTH, Math.min(MAX_SIDEBAR_WIDTH, Math.round(width)));
      persistSidebarWidth(w);
      set({ sidebarWidth: w });
    },

    hydrate: (snapshot) => {
      const surfaces: Record<string, SurfaceMeta> = {};
      for (const [id, s] of Object.entries(snapshot.surfaces)) {
        // M6: kind/url/filePath ride the snapshot as extra (schema-tolerant)
        // fields so a restored browser surface reloads its URL and panels
        // re-render their file/diff. `session-store` spreads unknown surface
        // keys through save + load, so no schema-package change is needed.
        const extra = s as typeof s & {
          diana?: DianaPane;
          profile?: DianaProfile;
          name?: string;
          kind?: SurfaceKind;
          url?: string | null;
          filePath?: string | null;
        };
        surfaces[id] = {
          ...(extra.diana || s.agentSessionId ? { diana: {
            label: extra.diana?.label ?? s.agentId ?? "Agent",
            role: extra.diana?.role ?? "Restored session",
            provider: extra.diana?.provider ?? null,
            profileId: extra.diana?.profileId ?? null,
            resumeSessionId: s.agentSessionId ?? extra.diana?.resumeSessionId ?? null,
            resumeProvider: s.agentId === "claude" || s.agentId === "codex" ? s.agentId : extra.diana?.resumeProvider ?? null,
          } } : {}),
          ...(extra.profile ? { profile: extra.profile } : {}),
          ...(typeof extra.name === "string" && extra.name.trim() ? { name: extra.name } : {}),
          id,
          kind: extra.kind ?? "terminal",
          shell: s.shell,
          distro: s.distro ?? null,
          cwd: s.cwd,
          pid: null, // fresh PTYs get new pids on respawn
          title: s.title,
          url: extra.url ?? null,
          filePath: extra.filePath ?? null,
          initialInput: null, // resume-on-restore rides RestoreSurface, not meta
        };
      }
      const workspaces: Workspace[] = snapshot.workspaces.map((w) => {
        // M9: canvas layout mode + floating rects ride the workspace snapshot as
        // (schema-tolerant) extra keys; restore them so a canvas workspace comes
        // back floating and toggling to splits still knows its retained rects.
        const extra = w as typeof w & {
          layoutMode?: LayoutMode;
          canvasPanes?: CanvasPane[];
        };
        return {
          id: w.id,
          customTitle: w.customTitle,
          tree: w.tree as TreeNode,
          focusedSurfaceId: w.focusedSurfaceId,
          layoutMode: extra.layoutMode === "canvas" ? "canvas" : "splits",
          canvasPanes: Array.isArray(extra.canvasPanes) ? extra.canvasPanes : [],
        };
      });
      if (workspaces.length === 0) return; // nothing to restore; keep the seed
      const activeWorkspaceId = workspaces.some((w) => w.id === snapshot.activeWorkspaceId)
        ? snapshot.activeWorkspaceId
        : workspaces[0]!.id;
      const width = Number.isFinite(snapshot.sidebarWidth)
        ? Math.max(MIN_SIDEBAR_WIDTH, Math.min(MAX_SIDEBAR_WIDTH, Math.round(snapshot.sidebarWidth)))
        : get().sidebarWidth;
      set({
        workspaces,
        activeWorkspaceId,
        surfaces,
        sidebarCollapsed: snapshot.sidebarCollapsed,
        sidebarWidth: width,
        // Resume the monotonic counters so new ids never collide with restored ones.
        wsSeq: snapshot.wsSeq,
        surfaceSeq: snapshot.surfaceSeq,
        nodeSeq: snapshot.nodeSeq,
      });
    },
  };
});

/** Count of live surfaces in a workspace (for close-confirm gating). */
export function workspaceSurfaceCount(ws: Workspace): number {
  return surfaceCount(ws.tree);
}
