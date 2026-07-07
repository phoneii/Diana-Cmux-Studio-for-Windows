import { describe, expect, it } from "vitest";
import { EventBus, subscribeParamsFromWire } from "../src/server/event-bus.js";
import type { JsonObject } from "../src/wire/json.js";

function collectSink() {
  const lines: JsonObject[] = [];
  let ended: string | undefined | null = null;
  return {
    lines,
    endedReason: () => ended,
    sink: {
      write(line: string): boolean {
        lines.push(JSON.parse(line) as JsonObject);
        return true;
      },
      end(reason?: string): void {
        ended = reason;
      },
    },
  };
}

const bare = { name: "workspace.created", category: "workspace", source: "workspace.lifecycle" };

describe("EventBus", () => {
  it("assigns a monotonic seq and stable frame ids", () => {
    const bus = new EventBus({ heartbeatIntervalSeconds: 0 });
    const first = bus.emit(bare);
    const second = bus.emit(bare);
    expect(first.seq).toBe(1);
    expect(second.seq).toBe(2);
    expect(first.id).toBe(`${bus.bootId}-1`);
    expect(first.protocol).toBe("cmux-events");
    expect(first.version).toBe(1);
    expect(first.type).toBe("event");
    expect(first.workspace_id).toBeNull();
    expect(first.payload).toEqual({});
  });

  it("writes the ack first with the documented resume metadata", () => {
    const bus = new EventBus({ heartbeatIntervalSeconds: 0 });
    bus.emit(bare);
    bus.emit(bare);
    const { lines, sink } = collectSink();
    bus.subscribe({ afterSeq: 1 }, sink);
    const ack = lines[0]!;
    expect(ack["type"]).toBe("ack");
    expect(ack["protocol"]).toBe("cmux-events");
    expect(ack["replay_count"]).toBe(1);
    const resume = ack["resume"] as JsonObject;
    expect(resume["after_seq"]).toBe(1);
    expect(resume["requested_after_seq"]).toBe(1);
    expect(resume["latest_seq"]).toBe(2);
    expect(resume["next_seq"]).toBe(3);
    expect(resume["gap"]).toBe(false);
    // The replayed event follows the ack.
    expect(lines[1]!["type"]).toBe("event");
    expect(lines[1]!["seq"]).toBe(2);
  });

  it("reports a resume gap when the cursor is newer than the process", () => {
    const bus = new EventBus({ heartbeatIntervalSeconds: 0 });
    bus.emit(bare);
    const { lines, sink } = collectSink();
    bus.subscribe({ afterSeq: 99 }, sink);
    const resume = (lines[0]!["resume"] as JsonObject)!;
    expect(resume["gap"]).toBe(true);
  });

  it("reports a resume gap when retained events were evicted", () => {
    const bus = new EventBus({ heartbeatIntervalSeconds: 0, replayLimit: 2 });
    for (let i = 0; i < 5; i += 1) bus.emit(bare);
    const { lines, sink } = collectSink();
    bus.subscribe({ afterSeq: 1 }, sink);
    const resume = (lines[0]!["resume"] as JsonObject)!;
    expect(resume["gap"]).toBe(true);
    expect(resume["oldest_seq"]).toBe(4);
  });

  it("delivers live events filtered by name and category", () => {
    const bus = new EventBus({ heartbeatIntervalSeconds: 0 });
    const { lines, sink } = collectSink();
    bus.subscribe({ categories: ["notification"] }, sink);
    bus.emit(bare); // filtered out
    bus.emit({ name: "notification.created", category: "notification", source: "notification.store" });
    const events = lines.filter((line) => line["type"] === "event");
    expect(events).toHaveLength(1);
    expect(events[0]!["name"]).toBe("notification.created");
  });

  it("replaces oversized payloads with payload_truncated", () => {
    const bus = new EventBus({ heartbeatIntervalSeconds: 0, maxFrameBytes: 256 });
    const { lines, sink } = collectSink();
    bus.subscribe({}, sink);
    bus.emit({ ...bare, payload: { blob: "x".repeat(1024) } });
    const event = lines.find((line) => line["type"] === "event")!;
    expect(event["payload"]).toEqual({ payload_truncated: true });
  });

  it("closes slow consumers with slow_consumer", () => {
    const bus = new EventBus({ heartbeatIntervalSeconds: 0, maxPendingEvents: 2 });
    let ended: string | undefined;
    bus.subscribe(
      {},
      {
        write: () => false, // permanently backpressured
        end: (reason?: string) => {
          ended = reason;
        },
      },
    );
    bus.emit(bare);
    bus.emit(bare);
    bus.emit(bare);
    expect(ended).toBe("slow_consumer");
  });

  it("parses wire params including aliases", () => {
    expect(
      subscribeParamsFromWire({
        after: 5,
        name: "workspace.created",
        category: ["workspace", "pane"],
        include_heartbeats: false,
      }),
    ).toEqual({
      afterSeq: 5,
      names: ["workspace.created"],
      categories: ["workspace", "pane"],
      includeHeartbeats: false,
    });
    expect(subscribeParamsFromWire({})).toEqual({ includeHeartbeats: true });
  });
});
