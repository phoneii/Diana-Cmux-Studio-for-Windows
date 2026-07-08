/**
 * Right-sidebar Dock (M9) — cmux's configurable right panel container, on
 * Windows. A resizable right-of-terminal sidebar with a mode picker (tabs)
 * hosting the file explorer, feed, task manager, and a dockable notifications
 * list. Toggled per-workspace (Ctrl+Alt+B); tabs switch via Ctrl+1..5. Panel
 * order + default come from dock.json (rightSidebarStore.config).
 *
 * The notifications tab reuses the M3a notification store (the bell overlay
 * panel stays too — this is the dockable second surface, per the plan).
 */
import { memo, useCallback } from "react";
import { FileExplorer } from "./FileExplorer";
import { FeedPanel } from "./FeedPanel";
import { TaskManagerPanel } from "./TaskManagerPanel";
import {
  MAX_RIGHT_SIDEBAR_WIDTH,
  MIN_RIGHT_SIDEBAR_WIDTH,
  useRightSidebarStore,
} from "./store/rightSidebarStore";
import { useWorkspaceStore } from "./store/workspaceStore";
import {
  dispatchNotifAction,
  navigateTo,
  useNotificationStore,
} from "./store/notificationStore";

const PANEL_LABEL: Record<string, string> = {
  files: "Files",
  feed: "Feed",
  tasks: "Tasks",
  notifications: "Alerts",
};
const PANEL_ICON: Record<string, string> = {
  files: "🗂",
  feed: "📡",
  tasks: "📊",
  notifications: "🔔",
};

/** Dockable notifications list (reuses the M3a store; not the bell overlay). */
const NotificationsDockPanel = memo(function NotificationsDockPanel() {
  const notifications = useNotificationStore((s) => s.view.notifications);
  return (
    <div className="nd-panel" data-testid="notifications-dock">
      <div className="nd-header">Notifications</div>
      <div className="nd-list">
        {notifications.length === 0 ? (
          <div className="nd-empty">No notifications</div>
        ) : (
          [...notifications].map((n) => (
            <button
              key={n.id}
              type="button"
              className={n.read ? "nd-row read" : "nd-row"}
              data-notif-id={n.id}
              onClick={() => {
                navigateTo({ workspaceId: n.workspaceId, surfaceId: n.surfaceId });
                void dispatchNotifAction({ type: "markRead", id: n.id });
              }}
            >
              <span className={n.read ? "nd-dot" : "nd-dot on"} aria-hidden />
              <span className="nd-text">
                <span className="nd-title">{n.title || "Notification"}</span>
                {n.body ? <span className="nd-body">{n.body}</span> : null}
              </span>
            </button>
          ))
        )}
      </div>
    </div>
  );
});

function panelFor(mode: string) {
  switch (mode) {
    case "files":
      return <FileExplorer />;
    case "feed":
      return <FeedPanel />;
    case "tasks":
      return <TaskManagerPanel />;
    case "notifications":
      return <NotificationsDockPanel />;
    default:
      return null;
  }
}

function RightSidebarImpl() {
  const config = useRightSidebarStore((s) => s.config);
  const mode = useRightSidebarStore((s) => s.mode);
  const setMode = useRightSidebarStore((s) => s.setMode);
  const width = useRightSidebarStore((s) => s.width);
  const setWidth = useRightSidebarStore((s) => s.setWidth);
  const openByWorkspace = useRightSidebarStore((s) => s.openByWorkspace);
  const activeWorkspaceId = useWorkspaceStore((s) => s.activeWorkspaceId);

  const visible = openByWorkspace[activeWorkspaceId] === true;

  const onResizeDown = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      e.preventDefault();
      const el = e.currentTarget;
      el.setPointerCapture(e.pointerId);
      document.body.classList.add("resizing-sidebar");
      const move = (ev: PointerEvent): void => {
        // Right sidebar: width grows as the pointer moves LEFT from the window edge.
        setWidth(window.innerWidth - ev.clientX);
      };
      const up = (ev: PointerEvent): void => {
        document.body.classList.remove("resizing-sidebar");
        el.releasePointerCapture(ev.pointerId);
        el.removeEventListener("pointermove", move);
        el.removeEventListener("pointerup", up);
      };
      el.addEventListener("pointermove", move);
      el.addEventListener("pointerup", up);
    },
    [setWidth],
  );

  if (!visible) return null;
  const clampedWidth = Math.max(MIN_RIGHT_SIDEBAR_WIDTH, Math.min(MAX_RIGHT_SIDEBAR_WIDTH, width));

  return (
    <>
      <div
        className="right-sidebar-resizer"
        onPointerDown={onResizeDown}
        role="separator"
        aria-orientation="vertical"
      />
      <div
        className="right-sidebar"
        style={{ width: clampedWidth }}
        data-testid="right-sidebar"
        data-mode={mode}
      >
        <div className="rs-tabs" role="tablist">
          {config.panels.map((id) => (
            <button
              key={id}
              type="button"
              role="tab"
              aria-selected={id === mode}
              className={id === mode ? "rs-tab active" : "rs-tab"}
              data-panel={id}
              title={PANEL_LABEL[id] ?? id}
              onClick={() => setMode(id)}
            >
              <span className="rs-tab-icon" aria-hidden>
                {PANEL_ICON[id] ?? "•"}
              </span>
              <span className="rs-tab-label">{PANEL_LABEL[id] ?? id}</span>
            </button>
          ))}
        </div>
        <div className="rs-body">{panelFor(mode)}</div>
      </div>
    </>
  );
}

export const RightSidebar = memo(RightSidebarImpl);
