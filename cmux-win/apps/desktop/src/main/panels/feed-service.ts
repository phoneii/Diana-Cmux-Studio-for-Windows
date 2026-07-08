/**
 * FeedService (M9) — the main-process producer of the agent-event Feed
 * (cmux's Vibe-Island / WorkstreamStore, on Windows). It holds a capped ring of
 * FeedItems and broadcasts each to every window; the renderer's feed store rings
 * them newest-first. Producers:
 *   - AgentService.handleHook → one item per agent hook (approval-request is
 *     flagged actionable so the panel shows a Respond button);
 *   - NotificationService → one item per created notification.
 * We also mirror each item onto the control event bus (feed.item.received) so
 * `cmux-win events` sees it, reusing the existing bus (plan: "reuse the events
 * bus"). No protocol-level approval injection happens here — Respond only
 * focuses the pane (the agent's own TUI owns the actual approval).
 */
import { ipcMain } from "electron";
import { Channels, type FeedItem } from "../../shared/ipc";
import type { EventService } from "../events/event-service";

const RING_CAP = 500;
let seq = 0;

export class FeedService {
  private readonly ring: FeedItem[] = [];
  private events: EventService | null = null;

  constructor(private readonly broadcast: (channel: string, payload: unknown) => void) {
    ipcMain.handle(Channels.feedGet, () => this.ring.slice());
  }

  setEventService(events: EventService): void {
    this.events = events;
  }

  /** Record + broadcast one feed item (newest appended; ring-capped). */
  push(input: Omit<FeedItem, "id" | "ts"> & { ts?: number }): FeedItem {
    seq += 1;
    const item: FeedItem = {
      id: `feed:${seq}`,
      ts: input.ts ?? Date.now(),
      kind: input.kind,
      agentId: input.agentId,
      agentName: input.agentName,
      title: input.title,
      body: input.body,
      surfaceId: input.surfaceId,
      workspaceId: input.workspaceId,
      actionable: input.actionable,
    };
    this.ring.push(item);
    if (this.ring.length > RING_CAP) this.ring.splice(0, this.ring.length - RING_CAP);
    this.broadcast(Channels.feedEvent, item);
    this.events?.emit({
      name: "feed.item.received",
      category: "agent",
      source: item.agentId ?? "agent",
      workspaceId: item.workspaceId,
      surfaceId: item.surfaceId,
      payload: { kind: item.kind, title: item.title, actionable: item.actionable },
    });
    return item;
  }

  dispose(): void {
    ipcMain.removeHandler(Channels.feedGet);
    this.ring.length = 0;
  }
}
