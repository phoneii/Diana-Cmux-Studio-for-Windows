import { useCallback, useMemo, useRef } from "react";
import { useWorkspaceStore, workspaceSurfaceCount, workspaceTitle } from "./store/workspaceStore";
import { useNotificationStore } from "./store/notificationStore";
import { useMetadataStore } from "./store/metadataStore";
import { useAgentStore } from "./store/agentStore";
import {
  SidebarRow,
  type SidebarRowActions,
  type SidebarRowMeta,
  type SidebarRowVM,
} from "./SidebarRow";
import type { MetadataSnapshot } from "../shared/ipc";

/** Project a hub MetadataSnapshot into the sidebar row's value snapshot. */
function toRowMeta(snap: MetadataSnapshot | undefined): SidebarRowMeta | null {
  if (!snap) return null;
  const git = snap.git ?? null;
  const pr = snap.pr ?? null;
  return {
    branch: git ? git.branch : null,
    detached: git ? git.detached : false,
    dirty: git ? git.dirty : false,
    ahead: git ? git.ahead : null,
    behind: git ? git.behind : null,
    pr: pr ? { number: pr.number, state: pr.state, checks: pr.checks } : null,
    ports: snap.ports ?? [],
  };
}

/**
 * Vertical workspace sidebar (cmux vertical tabs). Subscribes to the store
 * slices it needs, derives immutable row snapshots, and hands each memoized
 * row a value + a stable actions bundle so unrelated changes don't thrash the
 * list (cmux snapshot-boundary perf rule).
 */
export function Sidebar() {
  const workspaces = useWorkspaceStore((s) => s.workspaces);
  const surfaces = useWorkspaceStore((s) => s.surfaces);
  const activeId = useWorkspaceStore((s) => s.activeWorkspaceId);

  const selectWorkspace = useWorkspaceStore((s) => s.selectWorkspace);
  const closeWorkspace = useWorkspaceStore((s) => s.closeWorkspace);
  const newWorkspace = useWorkspaceStore((s) => s.newWorkspace);
  const reorderWorkspace = useWorkspaceStore((s) => s.reorderWorkspace);

  // M3a: notification roll-up per workspace (unread badge + latest text).
  const summaries = useNotificationStore((s) => s.view.workspaceSummaries);
  // M3b: per-workspace git/PR/ports metadata (mirror of main's hub).
  const metadata = useMetadataStore((s) => s.byWorkspace);
  // M5: per-workspace agent roll-up (name + merged status) from main.
  const agentWorkspaces = useAgentStore((s) => s.view.workspaces);

  const dragFrom = useRef<number | null>(null);
  const dragTo = useRef<number | null>(null);

  const rows: SidebarRowVM[] = useMemo(
    () =>
      workspaces.map((ws, index) => {
        const focused = surfaces[ws.focusedSurfaceId];
        // M4: a WSL surface shows its distro ("Ubuntu (WSL)") instead of the
        // resolved shell kind, so the sidebar keeps the distro identity even
        // when a Linux-dev spawn fell back to posix bash.
        const shell = focused?.distro
          ? `${focused.distro} (WSL)`
          : focused?.shell && focused.shell !== "auto"
            ? focused.shell
            : "shell";
        const cwd = focused?.cwd ?? "~";
        const summary = summaries[ws.id];
        const latest = summary?.latest;
        const latestText =
          latest !== null && latest !== undefined
            ? latest.body.trim() || latest.title.trim() || null
            : null;
        const agentState = agentWorkspaces[ws.id];
        const agent =
          agentState && (agentState.agentName || agentState.agentId)
            ? {
                name: agentState.agentName ?? agentState.agentId ?? "Agent",
                status: agentState.status,
              }
            : null;
        return {
          id: ws.id,
          index,
          title: workspaceTitle(ws, surfaces),
          subtitle: `${shell} · ${cwd}`,
          active: ws.id === activeId,
          unreadCount: summary?.unread ?? 0,
          latestText,
          meta: toRowMeta(metadata[ws.id]),
          agent,
        };
      }),
    [workspaces, surfaces, activeId, summaries, metadata, agentWorkspaces],
  );

  const actions: SidebarRowActions = useMemo(
    () => ({
      onSelect: (id) => selectWorkspace(id),
      onClose: (id) => {
        // Same gating as the Ctrl+Shift+W chord (shared-behavior policy):
        // confirm when more than one pane is running.
        const ws = useWorkspaceStore.getState().workspaces.find((w) => w.id === id);
        if (ws && workspaceSurfaceCount(ws) > 1) {
          const ok =
            typeof window.confirm === "function"
              ? window.confirm(
                  `Close this workspace? ${workspaceSurfaceCount(ws)} panes are running.`,
                )
              : true;
          if (!ok) return;
        }
        closeWorkspace(id);
      },
      onDragStart: (index) => {
        dragFrom.current = index;
      },
      onDragOverRow: (index) => {
        dragTo.current = index;
      },
      onDrop: () => {
        if (dragFrom.current !== null && dragTo.current !== null) {
          reorderWorkspace(dragFrom.current, dragTo.current);
        }
        dragFrom.current = null;
        dragTo.current = null;
      },
    }),
    [selectWorkspace, closeWorkspace, reorderWorkspace],
  );

  const onAdd = useCallback(() => newWorkspace(), [newWorkspace]);

  return (
    <aside className="sidebar" data-testid="sidebar">
      <div className="sidebar-scroll">
        {rows.map((row) => (
          <SidebarRow key={row.id} row={row} actions={actions} />
        ))}
      </div>
      <button type="button" className="sidebar-add" onClick={onAdd} title="New workspace (Ctrl+T)">
        <span className="sidebar-add-plus" aria-hidden>
          +
        </span>
        New workspace
      </button>
    </aside>
  );
}
