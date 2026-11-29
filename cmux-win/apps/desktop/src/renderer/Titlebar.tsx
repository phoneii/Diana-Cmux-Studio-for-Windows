import { useState } from "react";
import { useWorkspaceStore, workspaceTitle } from "./store/workspaceStore";
import { useNotificationStore } from "./store/notificationStore";
import { useShellCatalogStore } from "./store/shellCatalogStore";
import type { ShellCatalogEntry } from "../shared/ipc";
import { PRODUCT_NAME, PRODUCT_TAGLINE } from "./product";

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

  const unreadTotal = useNotificationStore((s) => s.view.unreadTotal);
  const panelOpen = useNotificationStore((s) => s.panelOpen);
  const togglePanel = useNotificationStore((s) => s.togglePanel);

  const active = workspaces.find((w) => w.id === activeId);
  const title = active ? workspaceTitle(active, surfaces) : PRODUCT_NAME;

  return (
    <div className="titlebar">
      <div className="diana-brand" role="img" aria-label={`${PRODUCT_NAME} — ${PRODUCT_TAGLINE}`}>
        <DianaMarkIcon />
        <span className="diana-brand-name">{PRODUCT_NAME}</span>
        <span className="diana-brand-product">Windows</span>
      </div>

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
        <NewWorkspaceButton />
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

/**
 * New-workspace "+" with a shell picker (M4). A plain click opens a menu of the
 * available shells (native + WSL distros, from the main-side catalog); choosing
 * one creates a workspace whose first surface runs that shell. The top entry is
 * always the platform default, so a fast click-through still gets a shell.
 */
function NewWorkspaceButton() {
  const newWorkspace = useWorkspaceStore((s) => s.newWorkspace);
  const entries = useShellCatalogStore((s) => s.entries);
  const [open, setOpen] = useState(false);

  const create = (entry: ShellCatalogEntry): void => {
    setOpen(false);
    const opts: { shell?: string; distro?: string } = { shell: entry.shell };
    if (entry.distro !== undefined) opts.distro = entry.distro;
    newWorkspace(opts);
  };

  return (
    <div className="tb-new-wrap">
      <button
        type="button"
        className={open ? "tb-btn on" : "tb-btn"}
        title="New workspace (Ctrl+T)"
        aria-label="New workspace"
        aria-haspopup="menu"
        aria-expanded={open}
        data-testid="titlebar-new-menu"
        onClick={() => {
          // No catalog yet (should not happen post-boot): fall back to a
          // default workspace rather than opening an empty menu.
          if (entries.length === 0) {
            newWorkspace();
            return;
          }
          setOpen((v) => !v);
        }}
      >
        <PlusIcon />
      </button>
      {open && (
        <>
          <div className="tb-menu-backdrop" onMouseDown={() => setOpen(false)} />
          <div className="tb-menu" role="menu" data-testid="shell-picker">
            <div className="tb-menu-header">New Workspace with Shell…</div>
            {entries.map((entry) => (
              <button
                type="button"
                key={entry.id}
                role="menuitem"
                className="tb-menu-item"
                data-testid="shell-picker-entry"
                data-shell-id={entry.id}
                data-shell-kind={entry.kind}
                onClick={() => create(entry)}
              >
                <span className={entry.kind === "wsl" ? "tb-menu-dot wsl" : "tb-menu-dot"} aria-hidden />
                {entry.label}
              </button>
            ))}
          </div>
        </>
      )}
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

function DianaMarkIcon() {
  return (
    <svg width="15" height="15" viewBox="0 0 16 16" fill="none" aria-hidden>
      <rect x="1.5" y="2.5" width="13" height="11" rx="2" stroke="currentColor" strokeWidth="1.2" />
      <path d="m4.5 6 2 2-2 2M8 10h3" stroke="currentColor" strokeWidth="1.2" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}
