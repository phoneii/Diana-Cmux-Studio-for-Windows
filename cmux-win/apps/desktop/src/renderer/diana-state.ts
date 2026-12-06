import { create } from "zustand";
import { useWorkspaceStore, type LayoutNode } from "./store/workspaceStore";
import type { DianaContext, DianaProfile } from "../shared/diana";
import { DEFAULT_PROFILES } from "./default-profiles";
import { PRODUCT_NAME } from "./product";
import { projectLayout } from "./project-layout";
import { mergeProfiles, parseStoredProfiles } from "./account-form";

export { DEFAULT_PROFILES };

function loadProfiles(): DianaProfile[] {
  try { return mergeProfiles(DEFAULT_PROFILES, parseStoredProfiles(localStorage.getItem("diana.profiles.v1"))); }
  catch { return DEFAULT_PROFILES; }
}

interface DianaState {
  context: DianaContext | null;
  profiles: DianaProfile[];
  dialog: "project" | "accounts" | null;
  zoomedSurface: string | null;
  panePages: Record<string, number>;
  error: string | null;
  launched: Record<string, number>;
  shellReturned: Record<string, boolean>;
  setDialog(value: DianaState["dialog"]): void;
  setZoom(value: string | null): void;
  setPanePage(workspaceId: string, page: number): void;
  setError(value: string | null): void;
  addProfile(profile: DianaProfile): Promise<void>;
  markLaunched(surfaceId: string): void;
  markShellReturned(surfaceId: string): void;
}

export const useDianaStore = create<DianaState>((set, get) => ({
  context: null,
  profiles: loadProfiles(),
  dialog: null,
  zoomedSurface: null,
  panePages: {},
  error: null,
  launched: {},
  shellReturned: {},
  setDialog: (dialog) => set({ dialog }),
  setZoom: (zoomedSurface) => set({ zoomedSurface }),
  setPanePage: (workspaceId, page) => set({ panePages: { ...get().panePages, [workspaceId]: page } }),
  setError: (error) => set({ error }),
  markLaunched: (surfaceId) => set({ launched: { ...get().launched, [surfaceId]: Date.now() }, shellReturned: { ...get().shellReturned, [surfaceId]: false } }),
  markShellReturned: (surfaceId) => {
    const launched = { ...get().launched };
    delete launched[surfaceId];
    set({ launched, shellReturned: { ...get().shellReturned, [surfaceId]: true } });
  },
  addProfile: async (profile) => {
    const profiles = await window.cwinmux.saveDianaProfiles([profile]);
    localStorage.setItem("diana.profiles.v1", JSON.stringify(profiles));
    set({ profiles });
  },
}));

export function createReferenceWorkspace(cwd: string, title: string): string | null {
  // One pane per account (owner 2026-11-29), no preset Frontend/Backend roles.
  const layout: LayoutNode = (projectLayout(useDianaStore.getState().profiles, cwd) as LayoutNode | null)
    ?? { type: "leaf", surface: { kind: "terminal", cwd } };
  const id = useWorkspaceStore.getState().applyLayout(layout);
  if (id) useWorkspaceStore.getState().setCustomTitle(id, title);
  useDianaStore.getState().setZoom(null);
  return id;
}

/** Migrate the old shell once without deleting any saved workspace. */
export async function initializeDiana(): Promise<void> {
  try {
    const context = await window.cwinmux.getDianaContext();
    const profiles = await window.cwinmux.saveDianaProfiles(mergeProfiles(useDianaStore.getState().profiles, context.profiles ?? []));
    localStorage.setItem("diana.profiles.v1", JSON.stringify(profiles));
    useDianaStore.setState({ context, profiles });
    if (localStorage.getItem("diana.workspace.v1") !== "1") {
      const state = useWorkspaceStore.getState();
      const emptySeed = state.workspaces.length === 1 && Object.values(state.surfaces).every((surface) => !surface.title && !surface.cwd);
      const seedId = state.workspaces[0]?.id;
      createReferenceWorkspace(context.cwd, PRODUCT_NAME);
      if (emptySeed && seedId) useWorkspaceStore.getState().closeWorkspace(seedId);
      localStorage.setItem("diana.workspace.v1", "1");
    }
  } catch {
    useDianaStore.getState().setError("เปิดข้อมูล workspace ไม่สำเร็จ ลองเปิดแอปใหม่");
  }
}
