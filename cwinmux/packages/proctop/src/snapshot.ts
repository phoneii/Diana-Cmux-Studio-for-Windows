/**
 * Builds per-surface process trees from a flat process list + a surface→rootPid
 * map. Mirrors cmux's expandedPIDs(rootPIDs:) — walk descendants of each shell
 * root — and attaches CPU% (from the delta tracker) + aggregates CPU/mem/count.
 */
import { CpuTracker } from "./cpu-tracker.js";
import type { ProcNode, ProcSource, RawProc, SurfaceProcTree } from "./types.js";

export interface BuildOptions {
  /** surfaceId → shell root pid (from SessionHost.pids()); null-pid surfaces skipped. */
  roots: Array<{ surfaceId: string; rootPid: number | null }>;
  source: ProcSource;
  tracker: CpuTracker;
  now?: number;
}

/** Build one snapshot: read all procs, then a tree per surface root. */
export async function buildSurfaceTrees(opts: BuildOptions): Promise<SurfaceProcTree[]> {
  const all = await opts.source.readAll();
  const now = opts.now ?? Date.now();

  const byPid = new Map<number, RawProc>();
  const childrenOf = new Map<number, number[]>();
  for (const p of all) {
    byPid.set(p.pid, p);
  }
  for (const p of all) {
    if (p.ppid !== p.pid) {
      const list = childrenOf.get(p.ppid);
      if (list) list.push(p.pid);
      else childrenOf.set(p.ppid, [p.pid]);
    }
  }

  // Refresh CPU% for every live pid this cycle so deltas are current, and prune.
  opts.tracker.retain(new Set(byPid.keys()));
  const cpuByPid = new Map<number, number>();
  for (const p of all) {
    cpuByPid.set(p.pid, opts.tracker.percent(p.pid, p.cpuTotal, opts.source.ticksPerSecond, now));
  }

  const trees: SurfaceProcTree[] = [];
  for (const { surfaceId, rootPid } of opts.roots) {
    if (rootPid === null || !byPid.has(rootPid)) {
      trees.push({ surfaceId, rootPid, processes: [], cpuPercent: 0, memoryBytes: 0, processCount: 0 });
      continue;
    }
    const seen = new Set<number>();
    let cpu = 0;
    let mem = 0;
    let count = 0;
    const build = (pid: number): ProcNode | null => {
      if (seen.has(pid)) return null; // guard against pid-reuse cycles
      seen.add(pid);
      const raw = byPid.get(pid);
      if (raw === undefined) return null;
      const pct = cpuByPid.get(pid) ?? 0;
      cpu += pct;
      mem += raw.memoryBytes;
      count += 1;
      const kids: ProcNode[] = [];
      for (const childPid of childrenOf.get(pid) ?? []) {
        const node = build(childPid);
        if (node !== null) kids.push(node);
      }
      return {
        pid,
        ppid: raw.ppid,
        name: raw.name,
        memoryBytes: raw.memoryBytes,
        cpuPercent: Math.round(pct * 10) / 10,
        children: kids,
      };
    };
    const root = build(rootPid);
    trees.push({
      surfaceId,
      rootPid,
      processes: root !== null ? [root] : [],
      cpuPercent: Math.round(cpu * 10) / 10,
      memoryBytes: mem,
      processCount: count,
    });
  }
  return trees;
}
