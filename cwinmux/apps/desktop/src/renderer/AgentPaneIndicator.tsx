import { useAgentStore } from "./store/agentStore";
import type { AgentStatus } from "../shared/ipc";

/**
 * A subtle per-pane agent indicator (M5): a small status dot in the pane's
 * corner strip, shown ONLY when an agent is active on the surface. A sibling
 * overlay (like NotificationRing) that subscribes to the agent store itself,
 * so agent-status churn never re-renders the cached terminal (perf rule).
 *
 * Deliberately minimal — no terminal re-render, no text — matching cmux's
 * lightweight per-pane presence cue; the sidebar row carries the full label.
 */
function statusTitle(name: string | null, status: AgentStatus): string {
  const label = status === "awaiting-input" ? "needs input" : status;
  return name ? `${name} · ${label}` : label;
}

export function AgentPaneIndicator({ surfaceId }: { surfaceId: string }) {
  const state = useAgentStore((s) => s.view.surfaces[surfaceId] ?? null);
  // Only render when there is a live agent signal (identified or non-idle).
  if (state === null) return null;
  if (state.agentId === null && state.agentName === null && state.status === "idle") return null;

  return (
    <div
      className={`agent-pane-dot agent-status-${state.status}`}
      data-testid="agent-pane-dot"
      data-surface-id={surfaceId}
      data-agent-status={state.status}
      title={statusTitle(state.agentName, state.status)}
      aria-hidden
    />
  );
}
