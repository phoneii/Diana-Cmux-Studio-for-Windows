/**
 * Renderer-side agent-state store (M5).
 *
 * The AUTHORITATIVE agent state lives in the main process (AgentService, which
 * merges hook > detector > activity signals per surface); this store is a
 * read-only mirror of the coalesced `agent:state` push, consumed by the sidebar
 * row (agent name + colored status dot) and the per-pane corner indicator.
 *
 * Like the notification mirror, this never re-renders the terminal: the pane
 * indicator subscribes to this store as a sibling overlay, so agent-status
 * churn stays off the typing-latency path.
 */
import { create } from "zustand";
import type { AgentStateView, AgentSurfaceState, AgentWorkspaceState } from "../../shared/ipc";

const EMPTY_VIEW: AgentStateView = { surfaces: {}, workspaces: {} };

export interface AgentUiStore {
  view: AgentStateView;
  setView: (view: AgentStateView) => void;
}

export const useAgentStore = create<AgentUiStore>((set) => ({
  view: EMPTY_VIEW,
  setView: (view) => set({ view }),
}));

/** Per-surface agent state (or null). */
export function surfaceAgent(surfaceId: string): AgentSurfaceState | null {
  return useAgentStore.getState().view.surfaces[surfaceId] ?? null;
}

/** Per-workspace agent roll-up (or null). */
export function workspaceAgent(workspaceId: string): AgentWorkspaceState | null {
  return useAgentStore.getState().view.workspaces[workspaceId] ?? null;
}

/**
 * Install the agent-state bridge: pull the initial view + subscribe to pushes.
 * Returns an unsubscribe (HMR hygiene).
 */
export function installAgentState(): () => void {
  const { setView } = useAgentStore.getState();
  void window.cwinmux.getAgentState().then(setView).catch(() => {});
  return window.cwinmux.onAgentState((view) => setView(view));
}
