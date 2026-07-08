/**
 * Pure process-tree types shared by the Linux (/proc) and Windows
 * (tasklist / Get-CimInstance) sampling paths. Field set mirrors the subset of
 * cmux's CmuxTopProcessInfo the task manager actually renders (pid, ppid, name,
 * cpu%, rss) — enough to build the per-surface pid tree + aggregate the CPU/mem
 * columns and drive tree-kill.
 */

/** A single sampled process (raw, before CPU% is computed from a delta). */
export interface RawProc {
  pid: number;
  ppid: number;
  name: string;
  /** Resident set size in bytes (RSS / working set). */
  memoryBytes: number;
  /**
   * Cumulative CPU time in the platform's native unit — Linux clock ticks
   * (utime+stime), Windows 100-ns intervals. Used only for delta CPU%; a source
   * that cannot supply it leaves it undefined and CPU% stays 0.
   */
  cpuTotal?: number;
}

/** A process with its CPU% resolved (from two samples) and children attached. */
export interface ProcNode {
  pid: number;
  ppid: number;
  name: string;
  memoryBytes: number;
  cpuPercent: number;
  children: ProcNode[];
}

/** The process tree rooted under one surface's shell + its aggregate totals. */
export interface SurfaceProcTree {
  surfaceId: string;
  /** The surface's shell pid (the PTY root), or null when it has no live PTY. */
  rootPid: number | null;
  /** Root process nodes (rootPid + any orphaned descendants), each with children. */
  processes: ProcNode[];
  /** Aggregate CPU% across the whole subtree. */
  cpuPercent: number;
  /** Aggregate RSS across the whole subtree. */
  memoryBytes: number;
  /** Count of processes in the subtree. */
  processCount: number;
}

/**
 * A process source: enumerates every visible process once per sample. Injectable
 * so Windows sampling is exec-parser-driven (and fixture-testable) and Linux
 * reads /proc directly.
 */
export interface ProcSource {
  /** The platform's cumulative-CPU unit denominator per second (Linux: clock ticks/s ≈ 100). */
  readonly ticksPerSecond: number;
  /** Enumerate all processes. May throw; callers handle. */
  readAll(): RawProc[] | Promise<RawProc[]>;
}
