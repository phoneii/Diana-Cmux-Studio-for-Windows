/**
 * Injectable time source shared by every poll-based provider and by
 * `MetadataHub`'s single timer wheel (see `index.ts`). Providers never call
 * `Date.now()` / `setTimeout()` directly so tests can fast-forward time
 * deterministically instead of sleeping in real time.
 */

export type TimerHandle = ReturnType<typeof setTimeout>;

export interface Clock {
  now(): number;
  setTimeout(callback: () => void, ms: number): TimerHandle;
  clearTimeout(handle: TimerHandle): void;
}

/** Real wall-clock time + real timers. */
export const systemClock: Clock = {
  now: () => Date.now(),
  setTimeout: (callback, ms) => setTimeout(callback, ms),
  clearTimeout: (handle) => clearTimeout(handle),
};

/**
 * Apply +/- `ratio` jitter to a base duration, e.g. `withJitter(60_000, 0.15)`
 * returns a value in `[51_000, 69_000)`. Used so many surfaces polling PR
 * status at the "same" interval don't all hit `gh`/GitHub in lockstep.
 */
export function withJitter(baseMs: number, ratio: number, random: () => number = Math.random): number {
  if (ratio <= 0) return baseMs;
  const span = baseMs * ratio * 2;
  return Math.max(0, baseMs - baseMs * ratio + random() * span);
}
