import { useState } from "react";
import { useWorkspaceStore, workspaceTitle } from "./store/workspaceStore";
import { createReferenceWorkspace, useDianaStore } from "./diana-state";
import { useRightSidebarStore } from "./store/rightSidebarStore";
import { AgentLauncher } from "./AgentLauncher";
import { ActivityIcon, AgentPlusIcon, FolderPlusIcon, GridIcon, RestoreIcon, SettingsIcon, SplitDownIcon, SplitRightIcon } from "./icons";
import { PRODUCT_NAME } from "./product";
import { collectSurfaces } from "./store/tree";
import { pageOf } from "./pane-pages";
import { getPane } from "./pane-registry";

/**
 * Action hierarchy, left to right: where you are (project) → the one primary
 * action (add agent) → layout (split / grid) → views (activity) → settings.
 * Each group is separated by a rule; labels collapse to icons when narrow.
 */
export function WorkspaceToolbar() {
  const workspaces = useWorkspaceStore((s) => s.workspaces);
  const surfaces = useWorkspaceStore((s) => s.surfaces);
  const activeId = useWorkspaceStore((s) => s.activeWorkspaceId);
  const active = workspaces.find((workspace) => workspace.id === activeId);
  const zoomed = useDianaStore((s) => s.zoomedSurface);
  const pageIndex = useDianaStore((s) => s.panePages[activeId] ?? 0);
  const leaves = active ? collectSurfaces(active.tree) : [];
  const { page, pages } = pageOf(leaves, active?.focusedSurfaceId ?? null, pageIndex);
  const [launcher, setLauncher] = useState(false);
  const cwd = active ? surfaces[active.focusedSurfaceId]?.cwd ?? useDianaStore.getState().context?.cwd : undefined;
  const split = (direction: "horizontal" | "vertical") => {
    useDianaStore.getState().setZoom(null);
    useWorkspaceStore.getState().splitSurface(direction, cwd ? { cwd } : {});
  };
  const changePage = (index: number) => {
    if (!active) return;
    const next = pageOf(leaves, null, index);
    const target = next.visible[0];
    if (!target) return;
    useDianaStore.getState().setZoom(null);
    useWorkspaceStore.getState().focusSurface(active.id, target);
    useDianaStore.getState().setPanePage(active.id, next.page);
    requestAnimationFrame(() => getPane(target)?.focus());
  };

  return (
    <div className="workspace-toolbar" role="toolbar" aria-label="Workspace actions" data-testid="workspace-toolbar">
      <div className="toolbar-group toolbar-project-group">
        <span className="workspace-toolbar-project" title={cwd ?? ""}>
          <strong>{active ? workspaceTitle(active, surfaces) : PRODUCT_NAME}</strong>
          {cwd && <small>{cwd}</small>}
        </span>
        <button type="button" className="tool-btn" aria-label="Add project" title="Add project (choose a folder)" onClick={() => useDianaStore.getState().setDialog("project")}>
          <FolderPlusIcon /><span className="tool-label">Project</span>
        </button>
      </div>

      <div className="toolbar-group">
        <button type="button" className="tool-btn toolbar-primary" aria-label="Add agent" title="Add an agent pane — you choose the account, then press Start" onClick={() => setLauncher(true)}>
          <AgentPlusIcon /><span className="tool-label">Add agent</span>
        </button>
      </div>

      <div className="toolbar-group" role="group" aria-label="Layout">
        {active?.layoutMode === "splits" && pages > 1 && (
          <>
            <button type="button" className="tool-btn" aria-label="Previous panes" title="Previous panes" disabled={page === 0} onClick={() => changePage(page - 1)}>◀</button>
            <span aria-live="polite" aria-atomic="true">{page + 1}/{pages}</span>
            <button type="button" className="tool-btn" aria-label="Next panes" title="Next panes" disabled={page === pages - 1} onClick={() => changePage(page + 1)}>▶</button>
          </>
        )}
        <button type="button" className="tool-btn" aria-label="Split right" title="Split right (Alt+Shift+=)" onClick={() => split("horizontal")}>
          <SplitRightIcon /><span className="tool-label">Split right</span>
        </button>
        <button type="button" className="tool-btn" aria-label="Split down" title="Split down (Alt+Shift+-)" onClick={() => split("vertical")}>
          <SplitDownIcon /><span className="tool-label">Split down</span>
        </button>
        <button type="button" className="tool-btn" aria-label="4-pane layout" title="Open a new 4-pane project (Hermes, Claude, Codex, Testing). Existing terminals stay alive." onClick={() => createReferenceWorkspace(cwd ?? "~", "Agent workspace")}>
          <GridIcon /><span className="tool-label">4 panes</span>
        </button>
        {zoomed && (
          <button type="button" className="tool-btn" aria-label="Show all panes" title="Leave maximized view" onClick={() => useDianaStore.getState().setZoom(null)}>
            <RestoreIcon /><span className="tool-label">Show all</span>
          </button>
        )}
      </div>

      <div className="toolbar-group toolbar-end">
        <button type="button" className="tool-btn" title="Activity, files and tasks" aria-label="Toggle activity panel" onClick={() => useRightSidebarStore.getState().toggle(activeId)}>
          <ActivityIcon /><span className="tool-label">Activity</span>
        </button>
        <button type="button" className="tool-btn" aria-label="Open settings" title="Settings (Ctrl+,)" data-testid="open-settings" onClick={() => window.cwinmux.openSettings()}>
          <SettingsIcon /><span className="tool-label">Settings</span>
        </button>
      </div>
      {launcher && <AgentLauncher onClose={() => setLauncher(false)} />}
    </div>
  );
}
