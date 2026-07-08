/**
 * Renderer-side sidebar metadata store (M3b).
 *
 * The AUTHORITATIVE metadata pipeline (git/PR/ports/cwd via @cmux-win/metadata's
 * MetadataHub) lives in the main process (MetadataService); this store is a
 * read-only mirror of the per-workspace snapshots pushed over `metadata:update`.
 * The sidebar derives immutable row snapshots from it, so a metadata change for
 * one workspace re-renders only that row (cmux snapshot-boundary perf rule) and
 * never touches a terminal pane.
 */
import { create } from "zustand";
import type { MetadataSnapshot } from "../../shared/ipc";

export interface MetadataUiStore {
  byWorkspace: Record<string, MetadataSnapshot>;
  setMetadata: (workspaceId: string, snapshot: MetadataSnapshot) => void;
  setAll: (all: Record<string, MetadataSnapshot>) => void;
}

export const useMetadataStore = create<MetadataUiStore>((set, get) => ({
  byWorkspace: {},
  setMetadata: (workspaceId, snapshot) =>
    set({ byWorkspace: { ...get().byWorkspace, [workspaceId]: snapshot } }),
  setAll: (all) => set({ byWorkspace: { ...all } }),
}));

/**
 * Install the metadata bridge: pull the initial map, then mirror every push.
 * Returns an unsubscribe (HMR hygiene).
 */
export function installMetadata(): () => void {
  const { setMetadata, setAll } = useMetadataStore.getState();
  void window.cwinmux.getMetadata().then(setAll).catch(() => {});
  return window.cwinmux.onMetadata((u) => setMetadata(u.workspaceId, u.snapshot));
}
