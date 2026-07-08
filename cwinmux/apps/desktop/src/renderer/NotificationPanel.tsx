import { useMemo } from "react";
import type { Notification } from "@cmux-win/notifications";
import {
  dispatchNotifAction,
  navigateTo,
  useNotificationStore,
} from "./store/notificationStore";
import { useWorkspaceStore, workspaceTitle } from "./store/workspaceStore";

/**
 * Notification panel (M3a) — cmux's NotificationsPage, on Windows.
 *
 * Newest-first list; each row shows an unread dot, title, time, body, and the
 * owning workspace as the metadata slot. Clicking a row navigates to that
 * workspace/surface and marks the entry read (Swift `openTerminalNotification`
 * + `markRead`). A "Mark all read" and a "Jump to unread" control sit in the
 * header (docs/notifications.md navigation). Unread entries are separated from
 * earlier (read) ones. Ported from Sources/NotificationsPage.swift.
 */
function timeLabel(ms: number): string {
  const d = new Date(ms);
  const h = d.getHours();
  const m = d.getMinutes();
  const hour12 = ((h + 11) % 12) + 1;
  const ampm = h < 12 ? "AM" : "PM";
  return `${hour12}:${String(m).padStart(2, "0")} ${ampm}`;
}

export function NotificationPanel() {
  const open = useNotificationStore((s) => s.panelOpen);
  const closePanel = useNotificationStore((s) => s.closePanel);
  const notifications = useNotificationStore((s) => s.view.notifications);
  const unreadTotal = useNotificationStore((s) => s.view.unreadTotal);

  const workspaces = useWorkspaceStore((s) => s.workspaces);
  const surfaces = useWorkspaceStore((s) => s.surfaces);

  const titleByWorkspace = useMemo(() => {
    const map: Record<string, string> = {};
    for (const ws of workspaces) map[ws.id] = workspaceTitle(ws, surfaces);
    return map;
  }, [workspaces, surfaces]);

  if (!open) return null;

  const unread = notifications.filter((n) => !n.read);
  const earlier = notifications.filter((n) => n.read);

  const onRow = (n: Notification): void => {
    navigateTo({ workspaceId: n.workspaceId, surfaceId: n.surfaceId });
    void dispatchNotifAction({ type: "markRead", id: n.id });
    closePanel();
  };

  const renderRow = (n: Notification) => (
    <button
      key={n.id}
      type="button"
      className={n.read ? "notif-row read" : "notif-row"}
      data-notif-id={n.id}
      data-surface-id={n.surfaceId ?? ""}
      onClick={() => onRow(n)}
    >
      <span className={n.read ? "notif-row-dot" : "notif-row-dot on"} aria-hidden />
      <span className="notif-row-body">
        <span className="notif-row-head">
          <span className="notif-row-title" title={n.title}>
            {n.title || "Notification"}
          </span>
          <span className="notif-row-time">{timeLabel(n.createdAt)}</span>
        </span>
        {n.body ? (
          <span className="notif-row-text" title={n.body}>
            {n.body}
          </span>
        ) : null}
        <span className="notif-row-meta">
          {titleByWorkspace[n.workspaceId] ?? n.workspaceId}
          {n.surfaceId ? ` · ${n.surfaceId}` : ""}
        </span>
      </span>
    </button>
  );

  return (
    <>
      {/* Click-away scrim (transparent). */}
      <div className="notif-scrim" onClick={closePanel} aria-hidden />
      <div className="notification-panel" role="dialog" aria-label="Notifications" data-testid="notification-panel">
        <div className="notif-header">
          <span className="notif-header-title">Notifications</span>
          <span className="notif-header-actions">
            <button
              type="button"
              className="notif-header-btn"
              disabled={unreadTotal === 0}
              title="Jump to latest unread (Ctrl+Shift+U)"
              onClick={() => {
                void dispatchNotifAction({ type: "jumpToLatestUnread" }).then((t) => {
                  navigateTo(t);
                });
              }}
            >
              Jump to unread
            </button>
            <button
              type="button"
              className="notif-header-btn"
              disabled={unreadTotal === 0}
              title="Mark all read"
              onClick={() => void dispatchNotifAction({ type: "markAllRead" })}
            >
              Mark all read
            </button>
          </span>
        </div>

        {notifications.length === 0 ? (
          <div className="notif-empty">No notifications</div>
        ) : (
          <div className="notif-list">
            {unread.length > 0 && (
              <>
                <div className="notif-section">Unread</div>
                {unread.map(renderRow)}
              </>
            )}
            {earlier.length > 0 && (
              <>
                <div className="notif-section">Earlier</div>
                {earlier.map(renderRow)}
              </>
            )}
          </div>
        )}
      </div>
    </>
  );
}
