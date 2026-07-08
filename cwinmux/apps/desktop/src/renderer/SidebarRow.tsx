import { memo } from "react";
import type { AgentStatus, PrState, PrChecksStatus } from "../shared/ipc";

/** cmux-style label for an agent status (sidebar metadata text). */
function agentStatusLabel(status: AgentStatus): string {
  switch (status) {
    case "running":
      return "working…";
    case "awaiting-input":
      return "needs input";
    case "idle":
      return "idle";
  }
}

/**
 * M3b: formatted git/PR/ports metadata for the sidebar's third line. A plain
 * value snapshot (no store handle) so the memoized row stays a pure render.
 */
export interface SidebarRowMeta {
  branch: string | null;
  detached: boolean;
  dirty: boolean;
  ahead: number | null;
  behind: number | null;
  pr: { number: number; state: PrState; checks: PrChecksStatus } | null;
  ports: number[];
}

export interface SidebarRowVM {
  id: string;
  index: number;
  title: string;
  /** Fallback metadata line: shell kind + cwd tail (shown when no git meta). */
  subtitle: string;
  active: boolean;
  /** M3a: unread notification count for this workspace (0 = none). */
  unreadCount: number;
  /** M3a: latest notification text shown as the row's metadata slot. */
  latestText: string | null;
  /** M3b: git/PR/ports metadata; null until the hub reports anything. */
  meta: SidebarRowMeta | null;
  /** M5: live agent on this workspace (name + merged status), or null. */
  agent: { name: string; status: AgentStatus } | null;
}

/** CI-checks glyph mirroring cmux's PR badge (pass ✓ / fail ✕ / pending •). */
function checksGlyph(checks: PrChecksStatus): string | null {
  switch (checks) {
    case "pass":
      return "✓";
    case "fail":
      return "✕";
    case "pending":
      return "•";
    default:
      return null;
  }
}

/** True when there is any git/PR/ports metadata worth rendering. */
export function hasMeta(m: SidebarRowMeta | null): m is SidebarRowMeta {
  return m !== null && (m.branch !== null || m.pr !== null || m.ports.length > 0);
}

function MetaLine({ meta }: { meta: SidebarRowMeta }) {
  const glyph = meta.pr ? checksGlyph(meta.pr.checks) : null;
  return (
    <div className="sidebar-row-git" data-testid="sidebar-metadata">
      {meta.branch !== null ? (
        <span className="sidebar-git-branch" data-testid="sidebar-branch">
          <span className="sidebar-git-glyph" aria-hidden>
            {meta.detached ? "➤" : "⎇"}
          </span>
          {meta.branch}
          {meta.dirty ? (
            <span className="sidebar-git-dirty" data-testid="sidebar-dirty" aria-hidden>
              ●
            </span>
          ) : null}
          {meta.ahead !== null && meta.ahead > 0 ? (
            <span className="sidebar-git-ahead">↑{meta.ahead}</span>
          ) : null}
          {meta.behind !== null && meta.behind > 0 ? (
            <span className="sidebar-git-behind">↓{meta.behind}</span>
          ) : null}
        </span>
      ) : null}
      {meta.pr !== null ? (
        <span
          className={`sidebar-pr-chip pr-${meta.pr.state}`}
          data-testid="sidebar-pr"
          title={`PR #${meta.pr.number} (${meta.pr.state})`}
        >
          #{meta.pr.number}
          {glyph ? <span className="sidebar-pr-checks">{glyph}</span> : null}
        </span>
      ) : null}
      {meta.ports.length > 0 ? (
        <span className="sidebar-ports" data-testid="sidebar-ports">
          {meta.ports.map((p) => (
            <span key={p} className="sidebar-port-pill" title={`Open localhost:${p}`}>
              :{p}
            </span>
          ))}
        </span>
      ) : null}
    </div>
  );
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
        {row.agent ? (
          <div
            className="sidebar-row-agent"
            data-testid="sidebar-agent"
            data-agent-status={row.agent.status}
            title={`${row.agent.name} · ${agentStatusLabel(row.agent.status)}`}
          >
            <span
              className={`agent-status-dot agent-status-${row.agent.status}`}
              aria-hidden
            />
            <span className="sidebar-agent-name">{row.agent.name}</span>
            <span className="sidebar-agent-status">{agentStatusLabel(row.agent.status)}</span>
          </div>
        ) : null}
        {row.latestText ? (
          <div
            className="sidebar-row-latest"
            data-testid="sidebar-latest"
            title={row.latestText}
          >
            {row.latestText}
          </div>
        ) : null}
        {/* Third line: git/PR/ports metadata when the hub has reported any,
            else the shell · cwd fallback (cmux row density). The notification
            text above takes visual precedence per the reference screenshot. */}
        {hasMeta(row.meta) ? (
          <MetaLine meta={row.meta} />
        ) : (
          <div className="sidebar-row-meta" title={row.subtitle}>
            {row.subtitle}
          </div>
        )}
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
