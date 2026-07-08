/**
 * Resume-session store (M5): the palette's "Resume agent session…" feed.
 *
 * Reads are throttled in main (AgentService caches transcript scans); this
 * store just holds the latest list and a `refresh()` the palette calls when it
 * opens. Selecting an entry spawns a NEW workspace in the session's cwd and
 * types the native resume command (`claude --resume <id>`, `codex resume <id>`)
 * so the agent re-attaches — mirroring cmux's resume flow.
 */
import { create } from "zustand";
import type { AgentSessionEntry } from "../../shared/ipc";
import { useWorkspaceStore } from "./workspaceStore";

export interface AgentSessionStore {
  entries: AgentSessionEntry[];
  loading: boolean;
  refresh: () => Promise<void>;
}

/** cwd of the active workspace's focused surface (the resume scan root). */
function activeCwd(): string | null {
  const s = useWorkspaceStore.getState();
  const ws = s.workspaces.find((w) => w.id === s.activeWorkspaceId);
  if (!ws) return null;
  return s.surfaces[ws.focusedSurfaceId]?.cwd ?? null;
}

export const useAgentSessionStore = create<AgentSessionStore>((set) => ({
  entries: [],
  loading: false,
  refresh: async () => {
    set({ loading: true });
    try {
      const entries = await window.cwinmux.listAgentSessions(activeCwd());
      set({ entries, loading: false });
    } catch {
      set({ loading: false });
    }
  },
}));

/** Human "3m ago" style age label. */
export function formatAge(ageMs: number): string {
  const s = Math.floor(ageMs / 1000);
  if (s < 60) return `${s}s ago`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m ago`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h}h ago`;
  return `${Math.floor(h / 24)}d ago`;
}

/**
 * Spawn a new workspace running an agent's resume command in the session's cwd.
 * The command is typed into the fresh surface's shell (initial input), so the
 * agent re-attaches its previous conversation.
 */
export function resumeSession(entry: AgentSessionEntry): void {
  useWorkspaceStore.getState().newWorkspace({
    ...(entry.cwd ? { cwd: entry.cwd } : {}),
    initialInput: entry.resumeCommand + "\r",
  });
}
