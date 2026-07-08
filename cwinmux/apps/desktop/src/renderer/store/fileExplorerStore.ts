/**
 * File-explorer store (M9) — the lazy directory tree behind the "Files" panel.
 *
 * Mirrors cmux's FileExplorerStore: rooted at the active workspace's focused
 * surface cwd (follows metadata cwd), lazy per-directory loading (children are
 * fetched only on expand), a persistent expanded-path set, and fs.watch refresh
 * scoped to the EXPANDED dirs (main watches them; a change re-reads just that
 * dir). Search is a name filter over the loaded tree (cmux type-ahead quick
 * search semantics: substring, name-only) producing a flat matched list.
 *
 * All fs I/O lives in main (window.cwinmux.readDir / watchDirs / onFsChanged);
 * this store holds only the derived UI tree.
 */
import { create } from "zustand";
import type { FsEntry } from "../../shared/ipc";
import { fuzzyMatch } from "../fuzzy";

/** One rendered tree row (flattened from root + expanded dirs). */
export interface ExplorerRow {
  path: string;
  name: string;
  isDir: boolean;
  depth: number;
  expanded: boolean;
}

export interface FileExplorerStore {
  root: string | null;
  /** dir path → its entries (undefined = not loaded yet). */
  childrenByPath: Record<string, FsEntry[] | undefined>;
  expanded: Record<string, boolean>;
  loading: Record<string, boolean>;
  errorByPath: Record<string, string | undefined>;
  query: string;
  selectedPath: string | null;

  setRoot: (root: string | null) => void;
  loadChildren: (path: string) => Promise<void>;
  toggle: (path: string) => void;
  expand: (path: string) => void;
  collapse: (path: string) => void;
  refresh: (dir: string) => void;
  setQuery: (query: string) => void;
  select: (path: string | null) => void;
  moveSelection: (delta: number) => void;
}

function joinPath(dir: string, name: string): string {
  const sep = dir.includes("\\") && !dir.includes("/") ? "\\" : "/";
  return dir.endsWith("/") || dir.endsWith("\\") ? `${dir}${name}` : `${dir}${sep}${name}`;
}

/** Push the current expanded-dir set (+root) to main for scoped fs.watch. */
function syncWatch(state: Pick<FileExplorerStore, "root" | "expanded">): void {
  const dirs = new Set<string>();
  if (state.root) dirs.add(state.root);
  for (const [path, on] of Object.entries(state.expanded)) if (on) dirs.add(path);
  try {
    window.cwinmux.watchDirs([...dirs]);
  } catch {
    /* main tearing down */
  }
}

export const useFileExplorerStore = create<FileExplorerStore>((set, get) => ({
  root: null,
  childrenByPath: {},
  expanded: {},
  loading: {},
  errorByPath: {},
  query: "",
  selectedPath: null,

  setRoot: (root) => {
    if (get().root === root) return;
    // New root: reset the tree, load the root's children, re-scope the watcher.
    set({ root, childrenByPath: {}, expanded: {}, loading: {}, errorByPath: {}, selectedPath: null });
    if (root) {
      void get().loadChildren(root);
    }
    syncWatch({ root, expanded: {} });
  },

  loadChildren: async (path) => {
    if (get().loading[path]) return;
    set((s) => ({ loading: { ...s.loading, [path]: true } }));
    let result: Awaited<ReturnType<typeof window.cwinmux.readDir>>;
    try {
      result = await window.cwinmux.readDir(path);
    } catch (e) {
      set((s) => ({
        loading: { ...s.loading, [path]: false },
        errorByPath: { ...s.errorByPath, [path]: e instanceof Error ? e.message : String(e) },
      }));
      return;
    }
    set((s) => ({
      loading: { ...s.loading, [path]: false },
      childrenByPath: { ...s.childrenByPath, [path]: result.entries },
      errorByPath: { ...s.errorByPath, [path]: result.error },
    }));
  },

  toggle: (path) => {
    if (get().expanded[path]) get().collapse(path);
    else get().expand(path);
  },

  expand: (path) => {
    set((s) => ({ expanded: { ...s.expanded, [path]: true } }));
    if (get().childrenByPath[path] === undefined) void get().loadChildren(path);
    syncWatch(get());
  },

  collapse: (path) => {
    set((s) => ({ expanded: { ...s.expanded, [path]: false } }));
    syncWatch(get());
  },

  refresh: (dir) => {
    // A watched dir changed: re-read it if it's the root or currently expanded.
    const s = get();
    if (dir === s.root || s.expanded[dir]) void s.loadChildren(dir);
  },

  setQuery: (query) => set({ query }),
  select: (path) => set({ selectedPath: path }),

  moveSelection: (delta) => {
    const rows = selectVisibleRows(get());
    if (rows.length === 0) return;
    const cur = get().selectedPath;
    const idx = rows.findIndex((r) => r.path === cur);
    const next = Math.max(0, Math.min(rows.length - 1, (idx < 0 ? 0 : idx) + delta));
    set({ selectedPath: rows[next]!.path });
  },
}));

/** Flatten root + expanded dirs into rendered rows (depth-first). */
export function selectVisibleRows(state: FileExplorerStore): ExplorerRow[] {
  const rows: ExplorerRow[] = [];
  const { root, childrenByPath, expanded, query } = state;
  if (!root) return rows;

  // Search mode: flat filtered list over every loaded entry (name substring/fuzzy).
  if (query.trim().length > 0) {
    const q = query.trim();
    for (const [dir, entries] of Object.entries(childrenByPath)) {
      for (const e of entries ?? []) {
        if (fuzzyMatch(q, e.name) !== null) {
          rows.push({ path: joinPath(dir, e.name), name: e.name, isDir: e.isDir, depth: 0, expanded: false });
        }
      }
    }
    rows.sort((a, b) => a.name.toLowerCase().localeCompare(b.name.toLowerCase()));
    return rows;
  }

  const walk = (dir: string, depth: number): void => {
    for (const e of childrenByPath[dir] ?? []) {
      const path = joinPath(dir, e.name);
      const isExpanded = e.isDir && expanded[path] === true;
      rows.push({ path, name: e.name, isDir: e.isDir, depth, expanded: isExpanded });
      if (isExpanded) walk(path, depth + 1);
    }
  };
  walk(root, 0);
  return rows;
}

/** Resolve a child path under a dir (for the double-click / open action). */
export function childPath(dir: string, name: string): string {
  return joinPath(dir, name);
}

/** Install the root follower + fs-change subscription. Returns unsubscribe. */
export function installFileExplorer(
  activeRootProvider: () => string | null,
  subscribeStore: (cb: () => void) => () => void,
): () => void {
  const sync = (): void => {
    const root = activeRootProvider();
    if (root) useFileExplorerStore.getState().setRoot(root);
  };
  sync();
  const offStore = subscribeStore(sync);
  const offFs = window.cwinmux.onFsChanged((e) => useFileExplorerStore.getState().refresh(e.dir));
  return () => {
    offStore();
    offFs();
  };
}
