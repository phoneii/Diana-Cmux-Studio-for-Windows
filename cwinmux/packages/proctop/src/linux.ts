/**
 * Linux /proc process source. Reads every /proc/<pid>/stat for ppid + cumulative
 * CPU (utime+stime, clock ticks) and /proc/<pid>/statm for RSS (resident pages ×
 * page size). This is the real, e2e-able path on the Linux dev loop.
 */
import { readdirSync, readFileSync } from "node:fs";
import type { ProcSource, RawProc } from "./types.js";

const PAGE_SIZE = 4096; // getpagesize() is 4K on x86_64/arm64 Linux.
const CLOCK_TICKS = 100; // sysconf(_SC_CLK_TCK) is 100 on virtually all Linux.

/** Parse one /proc/<pid>/stat line. The comm field is parenthesized and may
 *  contain spaces/parens, so split on the LAST ')' before the field list. */
export function parseProcStat(pid: number, stat: string, rssBytes: number): RawProc | null {
  const close = stat.lastIndexOf(")");
  const open = stat.indexOf("(");
  if (open < 0 || close < 0 || close < open) return null;
  const name = stat.slice(open + 1, close);
  const rest = stat.slice(close + 2).trim().split(/\s+/);
  // Fields after comm (0-indexed into `rest`): state=0, ppid=1, ... utime=11, stime=12.
  const ppid = Number(rest[1]);
  const utime = Number(rest[11]); // field 14 overall
  const stime = Number(rest[12]); // field 15 overall
  if (!Number.isFinite(ppid)) return null;
  const cpuTotal = Number.isFinite(utime) && Number.isFinite(stime) ? utime + stime : undefined;
  return { pid, ppid, name, memoryBytes: rssBytes, cpuTotal };
}

/** RSS in bytes from /proc/<pid>/statm (field 1 = resident pages). */
function readRss(pid: number): number {
  try {
    const statm = readFileSync(`/proc/${pid}/statm`, "utf8").trim().split(/\s+/);
    const residentPages = Number(statm[1]);
    return Number.isFinite(residentPages) ? residentPages * PAGE_SIZE : 0;
  } catch {
    return 0;
  }
}

export class LinuxProcSource implements ProcSource {
  readonly ticksPerSecond = CLOCK_TICKS;

  readAll(): RawProc[] {
    const out: RawProc[] = [];
    let entries: string[];
    try {
      entries = readdirSync("/proc");
    } catch {
      return out;
    }
    for (const entry of entries) {
      if (!/^\d+$/.test(entry)) continue;
      const pid = Number(entry);
      let stat: string;
      try {
        stat = readFileSync(`/proc/${pid}/stat`, "utf8");
      } catch {
        continue; // process vanished between readdir and read
      }
      const proc = parseProcStat(pid, stat, readRss(pid));
      if (proc !== null) out.push(proc);
    }
    return out;
  }
}
