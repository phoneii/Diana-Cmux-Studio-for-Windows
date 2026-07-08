import { useCallback, useMemo, useRef } from "react";
import { useWorkspaceStore, workspaceSurfaceCount, workspaceTitle } from "./store/workspaceStore";
import { useNotificationStore } from "./store/notificationStore";
import { SidebarRow, type SidebarRowActions, type SidebarRowVM } from "./SidebarRow";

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

  const dragFrom = useRef<number | null>(null);
  const dragTo = useRef<number | null>(null);

  const rows: SidebarRowVM[] = useMemo(
    () =>
      workspaces.map((ws, index) => {
        const focused = surfaces[ws.focusedSurfaceId];
        const shell = focused?.shell && focused.shell !== "auto" ? focused.shell : "shell";
        const cwd = focused?.cwd ?? "~";
        const summary = summaries[ws.id];
        const latest = summary?.latest;
        const latestText =
          latest !== null && latest !== undefined
            ? latest.body.trim() || latest.title.trim() || null
            : null;
        return {
          id: ws.id,
          index,
          title: workspaceTitle(ws, surfaces),
          subtitle: `${shell} · ${cwd}`,
          active: ws.id === activeId,
          unreadCount: summary?.unread ?? 0,
          latestText,
        };
      }),
    [workspaces, surfaces, activeId, summaries],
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
