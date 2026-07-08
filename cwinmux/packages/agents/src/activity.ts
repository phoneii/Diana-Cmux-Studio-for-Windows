/**
 * Detects active→idle transitions in PTY output by monitoring throughput
 * (not fragile pattern matching):
 *   - "active": sustained output > ACTIVE_THRESHOLD bytes over ACTIVE_WINDOW ms
 *   - "idle":   no output for IDLE_DELAY ms after an active period
 *   - active→idle fires ONCE, then waits for a fresh burst to re-arm
 *   - onActive fires ONCE per active cycle (the "running" / IPC-spam guard)
 *
 * Ported from wmux (https://github.com/openwong2kim/wmux), MIT, Copyright (c)
 * 2025 openwong2kim. See ATTRIBUTION.md. cmux-win replaces the ambient
 * Date.now/setTimeout with an injectable Clock so the scheduler is explicit
 * and testable, and keeps the reschedule-throttle hot-path optimization.
 */

/** Opaque timer handle from the injected clock. */
export type TimerHandle = unknown;

/** Minimal clock the monitor needs; defaults to the host globals. */
export interface Clock {
  now(): number;
  setTimeout(fn: () => void, ms: number): TimerHandle;
  clearTimeout(handle: TimerHandle): void;
}

/**
 * Default clock backed by the host globals. Using the globals (rather than
 * captured references) means `vi.useFakeTimers()` still drives the monitor in
 * tests that do not inject a clock.
 */
export const systemClock: Clock = {
  now: () => Date.now(),
  setTimeout: (fn, ms) => setTimeout(fn, ms),
  clearTimeout: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
};

interface PtyState {
  bytes: number;
  windowStart: number;
  active: boolean;
  notified: boolean; // active→idle already fired — waiting for new cycle
  activeFired: boolean; // onActive already fired this cycle
  idleTimer: TimerHandle | null;
  lastReschedule: number;
}

export interface ActivityMonitorOptions {
  readonly clock?: Clock;
  readonly activeThresholdBytes?: number;
  readonly activeWindowMs?: number;
  readonly idleDelayMs?: number;
  readonly rescheduleThrottleMs?: number;
}

export class ActivityMonitor {
  private readonly clock: Clock;
  private readonly activeThreshold: number;
  private readonly activeWindowMs: number;
  private readonly idleDelayMs: number;
  private readonly rescheduleThrottleMs: number;

  private states = new Map<string, PtyState>();
  private idleCallbacks: ((ptyId: string) => void)[] = [];
  private activeCallbacks: ((ptyId: string) => void)[] = [];

  constructor(options: ActivityMonitorOptions = {}) {
    this.clock = options.clock ?? systemClock;
    this.activeThreshold = options.activeThresholdBytes ?? 2000;
    this.activeWindowMs = options.activeWindowMs ?? 3000;
    this.idleDelayMs = options.idleDelayMs ?? 5000;
    this.rescheduleThrottleMs = options.rescheduleThrottleMs ?? 100;
  }

  /** Fires once when a PTY drops to idle after a sustained burst. */
  onActiveToIdle(callback: (ptyId: string) => void): () => void {
    this.idleCallbacks.push(callback);
    return () => {
      const idx = this.idleCallbacks.indexOf(callback);
      if (idx >= 0) this.idleCallbacks.splice(idx, 1);
    };
  }

  /** Fires once per active cycle when output crosses the throughput threshold. */
  onActive(callback: (ptyId: string) => void): () => void {
    this.activeCallbacks.push(callback);
    return () => {
      const idx = this.activeCallbacks.indexOf(callback);
      if (idx >= 0) this.activeCallbacks.splice(idx, 1);
    };
  }

  start(ptyId: string): void {
    this.states.set(ptyId, {
      bytes: 0,
      windowStart: this.clock.now(),
      active: false,
      notified: false,
      activeFired: false,
      idleTimer: null,
      lastReschedule: 0,
    });
  }

  feed(ptyId: string, byteCount: number): void {
    const s = this.states.get(ptyId);
    if (!s) return;

    const now = this.clock.now();

    if (now - s.windowStart > this.activeWindowMs) {
      s.bytes = 0;
      s.windowStart = now;
    }

    s.bytes += byteCount;

    if (!s.active && !s.notified && s.bytes > this.activeThreshold) {
      s.active = true;
    }

    if (s.notified && s.bytes > this.activeThreshold) {
      s.notified = false;
      s.active = true;
    }

    if (s.active) {
      if (!s.activeFired) {
        s.activeFired = true;
        this.activeCallbacks.forEach((cb) => cb(ptyId));
      }

      // Compare against null explicitly: an injected clock may hand back a
      // handle of `0` (a falsy but valid timer id), which a truthiness check
      // would wrongly treat as "no timer".
      if (s.idleTimer === null || now - s.lastReschedule >= this.rescheduleThrottleMs) {
        if (s.idleTimer !== null) this.clock.clearTimeout(s.idleTimer);
        s.lastReschedule = now;
        s.idleTimer = this.clock.setTimeout(() => {
          if (!s.active) return;
          s.active = false;
          s.notified = true;
          s.activeFired = false;
          s.idleTimer = null;
          this.idleCallbacks.forEach((cb) => cb(ptyId));
        }, this.idleDelayMs);
      }
    }
  }

  stop(ptyId: string): void {
    const s = this.states.get(ptyId);
    if (s && s.idleTimer !== null) this.clock.clearTimeout(s.idleTimer);
    this.states.delete(ptyId);
  }
}

/**
 * A deterministic manual clock for tests: advance time explicitly and it fires
 * due timers in scheduled order. No global fake timers needed.
 */
export class ManualClock implements Clock {
  private current: number;
  private seq = 0;
  private timers = new Map<number, { at: number; fn: () => void }>();

  constructor(startMs = 0) {
    this.current = startMs;
  }

  now(): number {
    return this.current;
  }

  setTimeout(fn: () => void, ms: number): TimerHandle {
    const id = this.seq++;
    this.timers.set(id, { at: this.current + ms, fn });
    return id;
  }

  clearTimeout(handle: TimerHandle): void {
    this.timers.delete(handle as number);
  }

  /** Advance time by `ms`, firing every timer whose deadline is reached. */
  advance(ms: number): void {
    const target = this.current + ms;
    // Fire in deadline order; re-check after each fire so re-scheduled timers
    // within the window also run.
    for (;;) {
      let nextId = -1;
      let nextAt = Infinity;
      for (const [id, t] of this.timers) {
        if (t.at <= target && t.at < nextAt) {
          nextAt = t.at;
          nextId = id;
        }
      }
      if (nextId < 0) break;
      const t = this.timers.get(nextId)!;
      this.timers.delete(nextId);
      this.current = t.at;
      t.fn();
    }
    this.current = target;
  }
}
