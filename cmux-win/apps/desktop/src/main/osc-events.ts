/**
 * OscEventHub — per-surface OSC terminal-event extraction and routing (M1).
 *
 * One @cmux-win/osc OscEventParser per surface. Every PTY onData chunk is fed
 * through the parser BEFORE output batching, observe-only: the raw stream is
 * never mutated, xterm renders it unchanged.
 *
 * Routing:
 *   title        -> renderer `term:title`, coalesced per surface with a 50ms
 *                   trailing throttle (title storms — e.g. build tools that
 *                   update the title per file — cost at most 20 IPC/s).
 *   prompt-mark  -> per-surface last-command state kept in main (exit code),
 *                   forwarded to the renderer as `term:prompt-mark`.
 *   notification -> logged in main + forwarded as `term:notification`
 *                   (full notification UI is M3).
 *
 * Every event is also appended to a bounded per-surface log (last
 * MAX_STORED_EVENTS, timestamped) exposed over `term:get-osc-events` for
 * tests/e2e via window.cwinmux.getOscEvents(surfaceId).
 *
 * Hot-path discipline: parser.write() returns a shared frozen empty array on
 * the (overwhelmingly common) chunks that complete no sequence — the loop
 * below allocates nothing in that case.
 */
import { OscEventParser, type OscTerminalEvent } from "@cmux-win/osc";
import type { SurfaceId, StoredOscEvent } from "../shared/ipc";
import { Channels } from "../shared/ipc";

const MAX_STORED_EVENTS = 100;
const TITLE_THROTTLE_MS = 50;

export interface LastCommandState {
  exitCode?: number;
  /** ms epoch of the D mark. */
  at: number;
}

interface SurfaceState {
  parser: OscEventParser;
  /** Bounded event log, oldest-first (kept after exit for the test hook). */
  events: StoredOscEvent[];
  /** Title coalescing. */
  lastTitleSentAt: number;
  pendingTitle: string | null;
  titleTimer: NodeJS.Timeout | null;
  /** Last completed command (OSC 133 D). */
  lastCommand: LastCommandState | null;
  currentTitle: string | null;
}

export type SendFn = (channel: string, payload: unknown) => void;

/** Notified when a surface emits an OSC 9/777/99 notification (M3a). */
export type OscNotificationSink = (
  surfaceId: SurfaceId,
  source: "osc9" | "osc777" | "osc99",
  title: string | null,
  body: string,
) => void;

export class OscEventHub {
  private readonly surfaces = new Map<SurfaceId, SurfaceState>();

  constructor(
    private readonly send: SendFn,
    /** M3a: forward notifications to the NotificationService (state machine). */
    private readonly onNotification?: OscNotificationSink,
    /** OSC 133 marks also tell the agent service when a shell command runs. */
    private readonly onPromptMark?: (surfaceId: SurfaceId, mark: string) => void,
  ) {}

  /** Create the surface's parser (idempotent). Call at spawn. */
  attach(surfaceId: SurfaceId): void {
    if (this.surfaces.has(surfaceId)) return;
    this.surfaces.set(surfaceId, {
      parser: new OscEventParser(),
      events: [],
      lastTitleSentAt: 0,
      pendingTitle: null,
      titleTimer: null,
      lastCommand: null,
      currentTitle: null,
    });
  }

  /** Feed one raw PTY chunk (before batching; the stream is not mutated). */
  feed(surfaceId: SurfaceId, chunk: string): void {
    const s = this.surfaces.get(surfaceId);
    if (!s) return;
    const events = s.parser.write(chunk);
    for (let i = 0; i < events.length; i += 1) {
      this.dispatch(surfaceId, s, events[i]!);
    }
  }

  /** PTY exited: drop the parser + throttle state, keep the event log. */
  detach(surfaceId: SurfaceId): void {
    const s = this.surfaces.get(surfaceId);
    if (!s) return;
    if (s.titleTimer) {
      clearTimeout(s.titleTimer);
      s.titleTimer = null;
    }
    // Flush a pending coalesced title so it isn't lost on fast exits.
    if (s.pendingTitle !== null) this.sendTitle(surfaceId, s);
    s.parser.reset();
  }

  /** Test/e2e hook: bounded event log for a surface, oldest-first. */
  getEvents(surfaceId: SurfaceId): StoredOscEvent[] {
    return this.surfaces.get(surfaceId)?.events ?? [];
  }

  /** Last completed command (exit code) for a surface, if any. */
  lastCommand(surfaceId: SurfaceId): LastCommandState | null {
    return this.surfaces.get(surfaceId)?.lastCommand ?? null;
  }

  /** Current (most recent) title for a surface, if any. */
  currentTitle(surfaceId: SurfaceId): string | null {
    return this.surfaces.get(surfaceId)?.currentTitle ?? null;
  }

  dispose(): void {
    for (const [id] of this.surfaces) this.detach(id);
    this.surfaces.clear();
  }

  // ── internals ─────────────────────────────────────────────────────────

  private dispatch(surfaceId: SurfaceId, s: SurfaceState, event: OscTerminalEvent): void {
    // Record for the test hook (bounded).
    s.events.push({ ...event, ts: Date.now() });
    if (s.events.length > MAX_STORED_EVENTS) s.events.shift();

    switch (event.kind) {
      case "title": {
        s.currentTitle = event.title;
        s.pendingTitle = event.title;
        const now = Date.now();
        if (now - s.lastTitleSentAt >= TITLE_THROTTLE_MS) {
          this.sendTitle(surfaceId, s);
        } else if (!s.titleTimer) {
          const wait = TITLE_THROTTLE_MS - (now - s.lastTitleSentAt);
          s.titleTimer = setTimeout(() => {
            s.titleTimer = null;
            if (s.pendingTitle !== null) this.sendTitle(surfaceId, s);
          }, wait);
        }
        return;
      }
      case "prompt-mark": {
        if (event.mark === "D") {
          s.lastCommand =
            event.exitCode !== undefined
              ? { exitCode: event.exitCode, at: Date.now() }
              : { at: Date.now() };
        }
        const payload: { surfaceId: SurfaceId; mark: string; exitCode?: number } = {
          surfaceId,
          mark: event.mark,
        };
        if (event.exitCode !== undefined) payload.exitCode = event.exitCode;
        this.send(Channels.promptMark, payload);
        this.onPromptMark?.(surfaceId, event.mark);
        return;
      }
      case "notification": {
        console.log(
          `[cmux-win] notification (${event.source}) surface=${surfaceId}: ` +
            `${event.title ? `${event.title}: ` : ""}${event.body}`,
        );
        this.send(Channels.notification, {
          surfaceId,
          source: event.source,
          title: event.title,
          body: event.body,
        });
        // M3a: drive the notification state machine (rings/badges/panel/toast).
        this.onNotification?.(surfaceId, event.source, event.title, event.body);
        return;
      }
    }
  }

  private sendTitle(surfaceId: SurfaceId, s: SurfaceState): void {
    const title = s.pendingTitle;
    s.pendingTitle = null;
    s.lastTitleSentAt = Date.now();
    if (title === null) return;
    this.send(Channels.title, { surfaceId, title });
  }
}
