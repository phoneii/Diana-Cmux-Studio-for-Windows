import { memo } from "react";

export interface SidebarRowVM {
  id: string;
  index: number;
  title: string;
  /** Second metadata line: shell kind + cwd tail (git/PR/ports land in M3). */
  subtitle: string;
  active: boolean;
  /** Unread-activity dot placeholder (real notification state is M3). */
  unread: boolean;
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
      <span className={row.unread ? "sidebar-dot on" : "sidebar-dot"} aria-hidden />
      <div className="sidebar-row-text">
        <div className="sidebar-row-title" title={row.title}>
          {row.title}
        </div>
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
