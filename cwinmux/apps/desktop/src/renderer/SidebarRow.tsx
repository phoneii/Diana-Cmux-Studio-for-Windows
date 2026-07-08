import { memo } from "react";

export interface SidebarRowVM {
  id: string;
  index: number;
  title: string;
  /** Metadata line: shell kind + cwd tail (git/PR/ports land later). */
  subtitle: string;
  active: boolean;
  /** M3a: unread notification count for this workspace (0 = none). */
  unreadCount: number;
  /** M3a: latest notification text shown as the row's metadata slot. */
  latestText: string | null;
}

export interface SidebarRowActions {
  onSelect: (id: string) => void;
  onClose: (id: string) => void;
  onDragStart: (index: number) => void;
  onDragOverRow: (index: number) => void;
  onDrop: () => void;
}

interface SidebarRowProps {
  row: SidebarRowVM;
  actions: SidebarRowActions;
}

/**
 * One workspace row. Receives an immutable value snapshot + a stable actions
 * bundle (cmux snapshot-boundary rule: rows never subscribe to the store), so
 * an unrelated workspace's title change re-renders only the row that changed.
 */
function SidebarRowImpl({ row, actions }: SidebarRowProps) {
  return (
    <div
      className={row.active ? "sidebar-row active" : "sidebar-row"}
      data-workspace-id={row.id}
      role="button"
      tabIndex={0}
      draggable
      onClick={() => actions.onSelect(row.id)}
      onKeyDown={(e) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          actions.onSelect(row.id);
        }
      }}
      onDragStart={(e) => {
        e.dataTransfer.effectAllowed = "move";
        e.dataTransfer.setData("text/plain", row.id);
        actions.onDragStart(row.index);
      }}
      onDragOver={(e) => {
        e.preventDefault();
        e.dataTransfer.dropEffect = "move";
        actions.onDragOverRow(row.index);
      }}
      onDrop={(e) => {
        e.preventDefault();
        actions.onDrop();
      }}
    >
      {row.unreadCount > 0 ? (
        <span className="sidebar-badge" data-testid="sidebar-badge" aria-hidden>
          {row.unreadCount > 99 ? "99+" : row.unreadCount}
        </span>
      ) : (
        <span className="sidebar-dot" aria-hidden />
      )}
      <div className="sidebar-row-text">
        <div className="sidebar-row-title" title={row.title}>
          {row.title}
        </div>
        {row.latestText ? (
          <div
            className="sidebar-row-latest"
            data-testid="sidebar-latest"
            title={row.latestText}
          >
            {row.latestText}
          </div>
        ) : null}
        <div className="sidebar-row-meta" title={row.subtitle}>
          {row.subtitle}
        </div>
      </div>
      <button
        type="button"
        className="sidebar-row-close"
        title="Close workspace"
        aria-label="Close workspace"
        onClick={(e) => {
          e.stopPropagation();
          actions.onClose(row.id);
        }}
      >
        ✕
      </button>
    </div>
  );
}

export const SidebarRow = memo(SidebarRowImpl);
