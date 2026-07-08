/**
 * Delta-based CPU% tracker. cmux's CmuxTopProcessCPUTracker keeps the previous
 * cumulative CPU total + timestamp per pid and computes
 *   cpu% = (Δcpu_units / ticksPerSecond) / Δseconds * 100
 * The FIRST sample for a pid yields 0% (no prior delta) — matching cmux, which
 * requires a ≥1s window; the task manager's 2s refresh gives valid deltas.
 */
export class CpuTracker {
  private prev = new Map<number, { total: number; at: number }>();

  /** Compute CPU% for a pid given its current cumulative total (native units). */
  percent(pid: number, total: number | undefined, ticksPerSecond: number, now = Date.now()): number {
    if (total === undefined) return 0;
    const prior = this.prev.get(pid);
    this.prev.set(pid, { total, at: now });
    if (prior === undefined) return 0;
    const dt = (now - prior.at) / 1000;
    if (dt <= 0) return 0;
    const dTotal = total - prior.total;
    if (dTotal <= 0) return 0;
    const pct = (dTotal / ticksPerSecond) / dt * 100;
    // Clamp to a sane range (multi-core can exceed 100; cap at 100 * cores-ish).
    return Math.max(0, Math.min(pct, 3200));
  }

  /** Drop pids no longer present so the map does not grow unbounded. */
  retain(livePids: Set<number>): void {
    for (const pid of this.prev.keys()) {
      if (!livePids.has(pid)) this.prev.delete(pid);
    }
  }
}
