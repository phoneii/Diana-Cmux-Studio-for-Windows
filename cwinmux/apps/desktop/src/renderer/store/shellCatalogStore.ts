/**
 * Shell catalog (M4) — the list of shells the "+" button and command palette
 * offer for "New Workspace with Shell…". Populated once from the main process
 * (native shells + WSL distros; on Linux dev the "auto" entry + fake distros).
 *
 * A tiny zustand store so both the titlebar picker and the (non-component)
 * palette row builder can read the same catalog, and a refresh can re-pull it.
 */
import { create } from "zustand";
import type { ShellCatalogEntry } from "../../shared/ipc";

export interface ShellCatalogStore {
  entries: ShellCatalogEntry[];
  loaded: boolean;
  load: () => Promise<void>;
}

export const useShellCatalogStore = create<ShellCatalogStore>((set) => ({
  entries: [],
  loaded: false,
  load: async () => {
    try {
      const entries = await window.cwinmux.getShellCatalog();
      set({ entries, loaded: true });
    } catch {
      set({ entries: [], loaded: true });
    }
  },
}));

/** Install the catalog fetch (call once at boot). Returns a no-op cleanup. */
export function installShellCatalog(): () => void {
  void useShellCatalogStore.getState().load();
  return () => {};
}
