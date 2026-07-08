/**
 * Right-sidebar (Dock) UI store (M9). The right sidebar is cmux's configurable
 * panel container — here it hosts fixed tool panels (file explorer / feed /
 * tasks / notifications) with a mode picker (Ctrl+1..5 switch actions,
 * Ctrl+Alt+B toggle). Panel order + default come from dock.json (main pushes
 * the DockConfig on install). Visibility is PER-WORKSPACE (plan divergence from
 * cmux's single global flag); width is a global, persisted preference.
 */
import { create } from "zustand";
import type { DockConfig } from "../../shared/ipc";

const WIDTH_KEY = "cwinmux.rightSidebarWidth";
const DEFAULT_WIDTH = 260; // cmux fileExplorer.width is 220; widen for the tab bar.
export const MIN_RIGHT_SIDEBAR_WIDTH = 200;
export const MAX_RIGHT_SIDEBAR_WIDTH = 640;

const DEFAULT_CONFIG: DockConfig = {
  panels: ["files", "feed", "tasks", "notifications"],
  defaultPanel: "files",
};

function loadWidth(): number {
  try {
    const v = Number(localStorage.getItem(WIDTH_KEY));
    if (Number.isFinite(v) && v >= MIN_RIGHT_SIDEBAR_WIDTH && v <= MAX_RIGHT_SIDEBAR_WIDTH) return v;
  } catch {
    /* no localStorage */
  }
  return DEFAULT_WIDTH;
}

export interface RightSidebarStore {
  config: DockConfig;
  /** Active panel id (one of config.panels). */
  mode: string;
  /** workspaceId → open? (per-workspace visibility). */
  openByWorkspace: Record<string, boolean>;
  width: number;

  setConfig: (config: DockConfig) => void;
  toggle: (workspaceId: string) => void;
  setVisible: (workspaceId: string, visible: boolean) => void;
  isVisible: (workspaceId: string) => boolean;
  setMode: (mode: string) => void;
  /** Show the sidebar (opening it if needed) and switch to a panel. */
  showPanel: (workspaceId: string, mode: string) => void;
  setWidth: (width: number) => void;
}

export const useRightSidebarStore = create<RightSidebarStore>((set, get) => ({
  config: DEFAULT_CONFIG,
  mode: DEFAULT_CONFIG.defaultPanel,
  openByWorkspace: {},
  width: loadWidth(),

  setConfig: (config) => set({ config, mode: config.defaultPanel }),

  toggle: (workspaceId) =>
    set((s) => ({
      openByWorkspace: { ...s.openByWorkspace, [workspaceId]: !s.openByWorkspace[workspaceId] },
    })),

  setVisible: (workspaceId, visible) =>
    set((s) => ({ openByWorkspace: { ...s.openByWorkspace, [workspaceId]: visible } })),

  isVisible: (workspaceId) => get().openByWorkspace[workspaceId] === true,

  setMode: (mode) => set({ mode }),

  showPanel: (workspaceId, mode) =>
    set((s) => ({
      mode: s.config.panels.includes(mode) ? mode : s.mode,
      openByWorkspace: { ...s.openByWorkspace, [workspaceId]: true },
    })),

  setWidth: (width) => {
    const w = Math.max(MIN_RIGHT_SIDEBAR_WIDTH, Math.min(MAX_RIGHT_SIDEBAR_WIDTH, Math.round(width)));
    try {
      localStorage.setItem(WIDTH_KEY, String(w));
    } catch {
      /* ignore */
    }
    set({ width: w });
  },
}));

/** Load the dock config from main once at boot. Returns an unsubscribe no-op. */
export function installDockConfig(): () => void {
  void window.cwinmux
    .getDockConfig()
    .then((cfg) => useRightSidebarStore.getState().setConfig(cfg))
    .catch(() => {});
  return () => {};
}
