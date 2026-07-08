import { useWorkspaceStore, workspaceTitle } from "./store/workspaceStore";
import { useNotificationStore } from "./store/notificationStore";

/**
 * Custom titlebar strip (drag region). Left cluster: sidebar toggle, a
 * notification bell (global unread badge; click toggles the panel), and a
 * new-workspace "+". Center-left shows the active workspace title. The right
 * side is left clear for the Windows overlay window controls
 * (window.titleBarOverlay reserves that space on win32; on Linux dev empty).
 */
export function Titlebar() {
  const workspaces = useWorkspaceStore((s) => s.workspaces);
  const surfaces = useWorkspaceStore((s) => s.surfaces);
  const activeId = useWorkspaceStore((s) => s.activeWorkspaceId);
  const collapsed = useWorkspaceStore((s) => s.sidebarCollapsed);
  const toggleSidebar = useWorkspaceStore((s) => s.toggleSidebar);
  const newWorkspace = useWorkspaceStore((s) => s.newWorkspace);

  const unreadTotal = useNotificationStore((s) => s.view.unreadTotal);
  const panelOpen = useNotificationStore((s) => s.panelOpen);
  const togglePanel = useNotificationStore((s) => s.togglePanel);

  const active = workspaces.find((w) => w.id === activeId);
  const title = active ? workspaceTitle(active, surfaces) : "cwinmux";

  return (
    <div className="titlebar">
      <div className="titlebar-controls">
        <button
          type="button"
          className={collapsed ? "tb-btn" : "tb-btn on"}
          title="Toggle sidebar (Ctrl+B)"
          aria-label="Toggle sidebar"
          onClick={toggleSidebar}
        >
          <SidebarIcon />
        </button>
        <button
          type="button"
          className={panelOpen ? "tb-btn on tb-bell" : "tb-btn tb-bell"}
          title="Notifications (Ctrl+I)"
          aria-label={unreadTotal > 0 ? `Notifications, ${unreadTotal} unread` : "Notifications"}
          data-testid="notif-bell"
          data-unread={unreadTotal}
          onClick={togglePanel}
        >
          <BellIcon />
          {unreadTotal > 0 && (
            <span className="tb-bell-badge" data-testid="notif-bell-badge">
              {unreadTotal > 99 ? "99+" : unreadTotal}
            </span>
          )}
        </button>
        <button
          type="button"
          className="tb-btn"
          title="New workspace (Ctrl+T)"
          aria-label="New workspace"
          onClick={newWorkspace}
        >
          <PlusIcon />
        </button>
      </div>

      <div className="titlebar-title">
        <FolderIcon />
        <span className="titlebar-title-text" title={title}>
          {title}
        </span>
      </div>

      <div className="titlebar-drag" />
    </div>
  );
}

/* Inline 12px icons (currentColor) — matches cmux HeaderChromeControlMetrics
   iconSize 12; no icon-font dependency. */

function SidebarIcon() {
  return (
    <svg width="13" height="13" viewBox="0 0 16 16" fill="none" aria-hidden>
      <rect x="1.5" y="2.5" width="13" height="11" rx="2" stroke="currentColor" strokeWidth="1.3" />
      <line x1="6.5" y1="2.5" x2="6.5" y2="13.5" stroke="currentColor" strokeWidth="1.3" />
    </svg>
  );
}

function BellIcon() {
  return (
    <svg width="13" height="13" viewBox="0 0 16 16" fill="none" aria-hidden>
      <path
        d="M8 2.2a3.6 3.6 0 0 0-3.6 3.6c0 3-1.2 3.9-1.2 3.9h9.6s-1.2-.9-1.2-3.9A3.6 3.6 0 0 0 8 2.2Z"
        stroke="currentColor"
        strokeWidth="1.2"
        strokeLinejoin="round"
      />
      <path d="M6.7 12.2a1.4 1.4 0 0 0 2.6 0" stroke="currentColor" strokeWidth="1.2" />
    </svg>
  );
}

function PlusIcon() {
  return (
    <svg width="13" height="13" viewBox="0 0 16 16" fill="none" aria-hidden>
      <line x1="8" y1="3" x2="8" y2="13" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
      <line x1="3" y1="8" x2="13" y2="8" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
    </svg>
  );
}

function FolderIcon() {
  return (
    <svg width="13" height="13" viewBox="0 0 16 16" fill="none" aria-hidden className="titlebar-folder">
      <path
        d="M1.8 4.2h4l1.2 1.4h7.2v6.4a1 1 0 0 1-1 1H2.8a1 1 0 0 1-1-1V4.2Z"
        fill="currentColor"
        opacity="0.75"
      />
    </svg>
  );
}
