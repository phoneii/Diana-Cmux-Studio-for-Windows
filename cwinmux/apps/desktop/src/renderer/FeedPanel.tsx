/**
 * Feed panel (M9) — the "Feed" tab of the right sidebar (cmux Vibe-Island /
 * FeedPanelView, on Windows). A newest-first chronological stream of agent
 * events across surfaces (hooks, approvals awaiting, notifications). Clicking a
 * row jumps to its surface; an actionable (approval-awaiting) row shows a
 * Respond button that focuses the pane — the actual approval happens in the
 * agent's own TUI (we never fake protocol-level approval).
 */
import { memo } from "react";
import type { FeedItem } from "../shared/ipc";
import { jumpToFeedItem, useFeedStore } from "./store/feedStore";

const KIND_ICON: Record<FeedItem["kind"], string> = {
  approval: "🔐",
  notification: "🔔",
  hook: "⚡",
  status: "•",
};

function relTime(ts: number): string {
  const secs = Math.max(0, Math.floor((Date.now() - ts) / 1000));
  if (secs < 60) return `${secs}s`;
  if (secs < 3600) return `${Math.floor(secs / 60)}m`;
  if (secs < 86400) return `${Math.floor(secs / 3600)}h`;
  return `${Math.floor(secs / 86400)}d`;
}

function FeedRow({ item }: { item: FeedItem }) {
  return (
    <div
      className={item.actionable ? "feed-row actionable" : "feed-row"}
      data-feed-id={item.id}
      data-surface-id={item.surfaceId ?? ""}
      data-kind={item.kind}
      onClick={() => jumpToFeedItem(item)}
    >
      <span className="feed-icon" aria-hidden>
        {KIND_ICON[item.kind]}
      </span>
      <span className="feed-body">
        <span className="feed-head">
          <span className="feed-title" title={item.title}>
            {item.title}
          </span>
          <span className="feed-time">{relTime(item.ts)}</span>
        </span>
        {item.body && (
          <span className="feed-text" title={item.body}>
            {item.body}
          </span>
        )}
        <span className="feed-meta">
          {item.agentName ?? "Agent"}
          {item.surfaceId ? ` · ${item.surfaceId}` : ""}
        </span>
      </span>
      {item.actionable && (
        <button
          type="button"
          className="feed-respond"
          data-testid="feed-respond"
          onClick={(e) => {
            e.stopPropagation();
            jumpToFeedItem(item);
          }}
        >
          Respond
        </button>
      )}
    </div>
  );
}

function FeedPanelImpl() {
  const items = useFeedStore((s) => s.items);
  const newestFirst = [...items].reverse();
  return (
    <div className="feed-panel" data-testid="feed-panel">
      <div className="feed-header">
        <span className="feed-header-title">Feed</span>
      </div>
      <div className="feed-list">
        {newestFirst.length === 0 ? (
          <div className="feed-empty">No agent activity yet</div>
        ) : (
          newestFirst.map((item) => <FeedRow key={item.id} item={item} />)
        )}
      </div>
    </div>
  );
}

export const FeedPanel = memo(FeedPanelImpl);
