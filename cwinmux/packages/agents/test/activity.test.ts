/**
 * Ported from wmux `ActivityMonitor.test.ts` (MIT, © 2025 openwong2kim; see
 * ATTRIBUTION.md), retargeted onto the injectable `ManualClock` — no global
 * fake timers, so timing is fully deterministic.
 */
import { describe, it, expect, beforeEach } from "vitest";
import { ActivityMonitor, ManualClock } from "../src/activity.js";

describe("ActivityMonitor", () => {
  let clock: ManualClock;
  let monitor: ActivityMonitor;
  let fired: string[];

  beforeEach(() => {
    clock = new ManualClock(0);
    monitor = new ActivityMonitor({ clock });
    fired = [];
    monitor.onActiveToIdle((id) => fired.push(id));
  });

  it("does not fire below the active threshold", () => {
    monitor.start("p1");
    monitor.feed("p1", 500);
    clock.advance(10_000);
    expect(fired).toEqual([]);
  });

  it("fires once on active→idle after a sustained burst", () => {
    monitor.start("p1");
    monitor.feed("p1", 3000);
    clock.advance(5000);
    expect(fired).toEqual(["p1"]);
  });

  it("does not re-fire from cursor-blink redraws after notify", () => {
    monitor.start("p1");
    monitor.feed("p1", 3000);
    clock.advance(5000);
    expect(fired).toEqual(["p1"]);
    for (let i = 0; i < 10; i++) {
      monitor.feed("p1", 50);
      clock.advance(500);
    }
    expect(fired).toEqual(["p1"]);
  });

  it("re-arms and fires again after a fresh sustained burst", () => {
    monitor.start("p1");
    monitor.feed("p1", 3000);
    clock.advance(5000);
    monitor.feed("p1", 3000);
    clock.advance(5000);
    expect(fired).toEqual(["p1", "p1"]);
  });

  it("handles many sub-threshold chunks and still detects idle", () => {
    monitor.start("p1");
    for (let i = 0; i < 1000; i++) {
      monitor.feed("p1", 10);
      clock.advance(1);
    }
    clock.advance(5000);
    expect(fired).toEqual(["p1"]);
  });

  it("stop() clears the idle timer and forgets the pty", () => {
    monitor.start("p1");
    monitor.feed("p1", 3000);
    monitor.stop("p1");
    clock.advance(10_000);
    expect(fired).toEqual([]);
  });

  it("feed() on an unknown pty is a no-op", () => {
    monitor.feed("nope", 5000);
    clock.advance(10_000);
    expect(fired).toEqual([]);
  });

  it("isolates state per pty", () => {
    monitor.start("p1");
    monitor.start("p2");
    monitor.feed("p1", 3000);
    clock.advance(5000);
    expect(fired).toEqual(["p1"]);
    monitor.feed("p2", 3000);
    clock.advance(5000);
    expect(fired).toEqual(["p1", "p2"]);
  });

  describe("onActive (burst start signal)", () => {
    let activeFired: string[];
    beforeEach(() => {
      activeFired = [];
      monitor.onActive((id) => activeFired.push(id));
    });

    it("fires once when output crosses the threshold", () => {
      monitor.start("p1");
      monitor.feed("p1", 3000);
      expect(activeFired).toEqual(["p1"]);
    });

    it("does NOT fire again within the same active cycle", () => {
      monitor.start("p1");
      monitor.feed("p1", 3000);
      monitor.feed("p1", 5000);
      monitor.feed("p1", 5000);
      expect(activeFired).toEqual(["p1"]);
    });

    it("re-arms after onActiveToIdle so the next cycle fires again", () => {
      monitor.start("p1");
      monitor.feed("p1", 3000);
      clock.advance(5000);
      expect(fired).toEqual(["p1"]);
      monitor.feed("p1", 3000);
      expect(activeFired).toEqual(["p1", "p1"]);
    });

    it("unsubscribe stops further fires", () => {
      const calls: string[] = [];
      const unsub = monitor.onActive((id) => calls.push(id));
      monitor.start("p1");
      monitor.feed("p1", 3000);
      expect(calls).toEqual(["p1"]);
      unsub();
      clock.advance(5000);
      monitor.feed("p1", 3000);
      expect(calls).toEqual(["p1"]);
    });
  });

  it("throttles idle-timer reschedule under heavy output", () => {
    let clears = 0;
    const throttleClock = new ManualClock(0);
    const wrapped = {
      now: () => throttleClock.now(),
      setTimeout: (fn: () => void, ms: number) => throttleClock.setTimeout(fn, ms),
      clearTimeout: (h: unknown) => {
        clears++;
        throttleClock.clearTimeout(h);
      },
    };
    const m = new ActivityMonitor({ clock: wrapped });
    m.start("p1");
    m.feed("p1", 3000);
    const baseline = clears;
    for (let i = 0; i < 50; i++) {
      m.feed("p1", 100);
      throttleClock.advance(10);
    }
    expect(clears - baseline).toBeLessThanOrEqual(8);
  });
});
