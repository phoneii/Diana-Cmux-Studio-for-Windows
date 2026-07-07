/**
 * Reconnectable NDJSON event stream — per docs/events.md and the upstream
 * `CmuxEventBus` / `CmuxEventStream` (Sources/CmuxEventBus.swift:263,
 * Sources/CmuxEventStream.swift).
 *
 * Single union-scoped delivery: ONE process-wide monotonic `seq`, one bounded
 * in-memory replay ring, and fan-out pushes to subscribers — NOT per-subscriber
 * poll loops (a documented upstream dead-end; see PLAN.md).
 *
 * Bounds (docs/events.md:172-180): 4,096 replay events, 16 KiB per encoded
 * frame (oversized payloads replaced with `payload_truncated: true`), and a
 * 1,024-frame pending queue per subscriber before a `slow_consumer` close.
 */
import { randomUUID } from "node:crypto";
import { encodeValue } from "../wire/codec.js";
import type { JsonObject, JsonValue } from "../wire/json.js";

export const EVENTS_PROTOCOL = "cmux-events";
export const EVENTS_VERSION = 1;
export const DEFAULT_REPLAY_LIMIT = 4096;
export const DEFAULT_MAX_FRAME_BYTES = 16 * 1024;
export const DEFAULT_MAX_PENDING_EVENTS = 1024;
export const DEFAULT_HEARTBEAT_INTERVAL_SECONDS = 15;

/** Input to `EventBus.emit`. */
export interface EventInput {
  readonly name: string;
  readonly category: string;
  readonly source: string;
  readonly workspaceId?: string | null;
  readonly surfaceId?: string | null;
  readonly paneId?: string | null;
  readonly windowId?: string | null;
  readonly payload?: JsonObject;
}

/** One emitted event frame (docs/events.md:97-125). */
export interface EventFrame extends JsonObject {
  type: "event";
  protocol: typeof EVENTS_PROTOCOL;
  version: typeof EVENTS_VERSION;
  boot_id: string;
  seq: number;
  id: string;
  name: string;
  category: string;
  source: string;
  occurred_at: string;
  workspace_id: string | null;
  surface_id: string | null;
  pane_id: string | null;
  window_id: string | null;
  payload: JsonObject;
}

/** Subscription filters/params (docs/events.md:44-52). */
export interface SubscribeParams {
  readonly afterSeq?: number;
  readonly names?: readonly string[];
  readonly categories?: readonly string[];
  readonly includeHeartbeats?: boolean;
}

/** Where frames are written. `write` returns false when backpressured. */
export interface SubscriberSink {
  write(line: string): boolean;
  end(reason?: string): void;
}

export interface Subscription {
  readonly subscriptionId: string;
  /** The already-written ack frame (for inspection/tests). */
  readonly ack: JsonObject;
  unsubscribe(): void;
  /** Signal that the sink drained its backlog (resets the pending count). */
  drained(): void;
}

export interface EventBusOptions {
  readonly replayLimit?: number;
  readonly maxFrameBytes?: number;
  readonly maxPendingEvents?: number;
  readonly heartbeatIntervalSeconds?: number;
  /** Injectable clock for tests. */
  readonly now?: () => Date;
}

interface SubscriberState {
  readonly subscriptionId: string;
  readonly sink: SubscriberSink;
  readonly names: ReadonlySet<string>;
  readonly categories: ReadonlySet<string>;
  readonly includeHeartbeats: boolean;
  pendingCount: number;
}

/** Parses the wire params of an `events.stream` request into SubscribeParams. */
export function subscribeParamsFromWire(params: JsonObject): SubscribeParams {
  const afterRaw = params["after_seq"] ?? params["after"];
  const afterSeq = typeof afterRaw === "number" && Number.isFinite(afterRaw) ? afterRaw : undefined;
  const names = stringList(params["names"] ?? params["name"]);
  const categories = stringList(params["categories"] ?? params["category"]);
  const includeHeartbeats =
    typeof params["include_heartbeats"] === "boolean"
      ? (params["include_heartbeats"] as boolean)
      : true;
  const result: {
    afterSeq?: number;
    names?: string[];
    categories?: string[];
    includeHeartbeats: boolean;
  } = { includeHeartbeats };
  if (afterSeq !== undefined) result.afterSeq = afterSeq;
  if (names.length > 0) result.names = names;
  if (categories.length > 0) result.categories = categories;
  return result;
}

function stringList(value: JsonValue | undefined): string[] {
  if (typeof value === "string") {
    const trimmed = value.trim();
    return trimmed.length > 0 ? [trimmed] : [];
  }
  if (Array.isArray(value)) {
    return value.filter((item): item is string => typeof item === "string");
  }
  return [];
}

/** The single, process-wide event bus. */
export class EventBus {
  readonly bootId: string = randomUUID().toUpperCase();

  private readonly replayLimit: number;
  private readonly maxFrameBytes: number;
  private readonly maxPendingEvents: number;
  private readonly heartbeatIntervalSeconds: number;
  private readonly now: () => Date;

  private lastSeq = 0;
  private readonly replay: EventFrame[] = [];
  private readonly subscribers = new Set<SubscriberState>();
  private heartbeatTimer: NodeJS.Timeout | undefined;

  constructor(options: EventBusOptions = {}) {
    this.replayLimit = options.replayLimit ?? DEFAULT_REPLAY_LIMIT;
    this.maxFrameBytes = options.maxFrameBytes ?? DEFAULT_MAX_FRAME_BYTES;
    this.maxPendingEvents = options.maxPendingEvents ?? DEFAULT_MAX_PENDING_EVENTS;
    this.heartbeatIntervalSeconds =
      options.heartbeatIntervalSeconds ?? DEFAULT_HEARTBEAT_INTERVAL_SECONDS;
    this.now = options.now ?? (() => new Date());
  }

  /** The latest assigned sequence (0 before any emit). */
  get latestSeq(): number {
    return this.lastSeq;
  }

  /** Emits one event: assigns `seq`, retains it, and fans out. */
  emit(input: EventInput): EventFrame {
    const seq = ++this.lastSeq;
    const frame: EventFrame = {
      type: "event",
      protocol: EVENTS_PROTOCOL,
      version: EVENTS_VERSION,
      boot_id: this.bootId,
      seq,
      id: `${this.bootId}-${seq}`,
      name: input.name,
      category: input.category,
      source: input.source,
      occurred_at: this.now().toISOString(),
      workspace_id: input.workspaceId ?? null,
      surface_id: input.surfaceId ?? null,
      pane_id: input.paneId ?? null,
      window_id: input.windowId ?? null,
      payload: input.payload ?? {},
    };

    this.replay.push(frame);
    if (this.replay.length > this.replayLimit) {
      this.replay.splice(0, this.replay.length - this.replayLimit);
    }

    for (const subscriber of [...this.subscribers]) {
      if (!this.matches(subscriber, frame)) continue;
      this.deliver(subscriber, this.encodeFrame(frame));
    }
    return frame;
  }

  /**
   * Subscribes a sink: writes the ack frame, replays retained events after
   * the requested cursor, then delivers live events until unsubscribed.
   */
  subscribe(params: SubscribeParams, sink: SubscriberSink): Subscription {
    const subscriber: SubscriberState = {
      subscriptionId: randomUUID().toUpperCase(),
      sink,
      names: new Set(params.names ?? []),
      categories: new Set(params.categories ?? []),
      includeHeartbeats: params.includeHeartbeats ?? true,
      pendingCount: 0,
    };

    const requestedAfter = params.afterSeq ?? 0;
    const oldestRetained = this.replay.length > 0 ? this.replay[0]!.seq : this.lastSeq + 1;
    // gap: the cursor is older than what is still retained, or newer than the
    // current process (docs/events.md:89-93).
    const gap =
      requestedAfter > 0 &&
      (requestedAfter < oldestRetained - 1 || requestedAfter > this.lastSeq);

    const replayFrames = this.replay.filter(
      (frame) => frame.seq > requestedAfter && this.matches(subscriber, frame),
    );

    const ack: JsonObject = {
      type: "ack",
      protocol: EVENTS_PROTOCOL,
      version: EVENTS_VERSION,
      boot_id: this.bootId,
      subscription_id: subscriber.subscriptionId,
      heartbeat_interval_seconds: this.heartbeatIntervalSeconds,
      replay_count: replayFrames.length,
      resume: {
        after_seq: requestedAfter,
        requested_after_seq: requestedAfter,
        oldest_seq: this.replay.length > 0 ? oldestRetained : 0,
        latest_seq: this.lastSeq,
        next_seq: this.lastSeq + 1,
        gap,
      },
      filters: {
        names: [...subscriber.names],
        categories: [...subscriber.categories],
      },
    };

    sink.write(encodeValue(ack));
    for (const frame of replayFrames) {
      this.deliver(subscriber, this.encodeFrame(frame));
    }

    this.subscribers.add(subscriber);
    this.ensureHeartbeatTimer();

    return {
      subscriptionId: subscriber.subscriptionId,
      ack,
      unsubscribe: () => this.remove(subscriber),
      drained: () => {
        subscriber.pendingCount = 0;
      },
    };
  }

  /** Stops the heartbeat timer and drops every subscriber. */
  close(): void {
    for (const subscriber of [...this.subscribers]) {
      this.remove(subscriber);
    }
  }

  private matches(subscriber: SubscriberState, frame: EventFrame): boolean {
    if (subscriber.names.size > 0 && !subscriber.names.has(frame.name)) return false;
    if (subscriber.categories.size > 0 && !subscriber.categories.has(frame.category)) return false;
    return true;
  }

  private encodeFrame(frame: EventFrame): string {
    let line = encodeValue(frame);
    if (Buffer.byteLength(line, "utf8") > this.maxFrameBytes) {
      const truncated: EventFrame = { ...frame, payload: { payload_truncated: true } };
      line = encodeValue(truncated);
    }
    return line;
  }

  private deliver(subscriber: SubscriberState, line: string): void {
    let flushed: boolean;
    try {
      flushed = subscriber.sink.write(line);
    } catch {
      this.remove(subscriber);
      return;
    }
    if (flushed) {
      subscriber.pendingCount = 0;
      return;
    }
    subscriber.pendingCount += 1;
    if (subscriber.pendingCount > this.maxPendingEvents) {
      this.remove(subscriber, "slow_consumer");
    }
  }

  private remove(subscriber: SubscriberState, reason?: string): void {
    if (!this.subscribers.delete(subscriber)) return;
    try {
      subscriber.sink.end(reason);
    } catch {
      // Sink already gone.
    }
    if (this.subscribers.size === 0 && this.heartbeatTimer !== undefined) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = undefined;
    }
  }

  private ensureHeartbeatTimer(): void {
    if (this.heartbeatTimer !== undefined || this.heartbeatIntervalSeconds <= 0) return;
    this.heartbeatTimer = setInterval(() => {
      const heartbeatBase = {
        type: "heartbeat",
        protocol: EVENTS_PROTOCOL,
        version: EVENTS_VERSION,
        boot_id: this.bootId,
        latest_seq: this.lastSeq,
        occurred_at: this.now().toISOString(),
      };
      for (const subscriber of [...this.subscribers]) {
        if (!subscriber.includeHeartbeats) continue;
        this.deliver(
          subscriber,
          encodeValue({ ...heartbeatBase, subscription_id: subscriber.subscriptionId }),
        );
      }
    }, this.heartbeatIntervalSeconds * 1000);
    this.heartbeatTimer.unref?.();
  }
}
