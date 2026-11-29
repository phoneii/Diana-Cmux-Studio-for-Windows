import { useAgentStore } from "./store/agentStore";
import { useMetadataStore } from "./store/metadataStore";
import { useNotificationStore } from "./store/notificationStore";
import { useWorkspaceStore, workspaceTitle } from "./store/workspaceStore";

export function DianaStatusBar() {
  const workspaces = useWorkspaceStore((s) => s.workspaces);
  const surfaces = useWorkspaceStore((s) => s.surfaces);
  const activeId = useWorkspaceStore((s) => s.activeWorkspaceId);
  const agents = useAgentStore((s) => s.view.surfaces);
  const metadata = useMetadataStore((s) => s.byWorkspace[activeId] ?? null);
  const unread = useNotificationStore((s) => s.view.unreadTotal);

  const active = workspaces.find((workspace) => workspace.id === activeId);
  const states = Object.values(agents).filter((agent) => surfaces[agent.surfaceId] && (agent.agentId || agent.agentName));
  const running = states.filter((agent) => agent.status === "running").length;
  const waiting = states.filter((agent) => agent.status === "awaiting-input").length;
  const project = active ? workspaceTitle(active, surfaces) : "No project";
  const branch = metadata?.git?.branch ?? "No Git branch";

  return (
    <footer className="diana-statusbar" aria-label="cmux Studio workspace status">
      <span><strong>{states.length}</strong> Active agents</span>
      <span><strong>{running}</strong> Working</span>
      <span><strong>{waiting}</strong> Waiting</span>
      <span>{unread} Notifications</span>
      <span className="diana-statusbar-grow" title={project}>{project}</span>
      <span title={branch}>{branch}</span>
      <span className="diana-bridge-ok" title="Native terminal session"><i aria-hidden /> Native terminals</span>
    </footer>
  );
}
