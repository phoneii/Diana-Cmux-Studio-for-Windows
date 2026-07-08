/**
 * Listening-TCP-port discovery, scoped to a process subtree (the pids rooted
 * at a surface's shell), mirroring upstream cmux's `Sources/PortScanner.swift`
 * *shape* (kick → coalesce → burst-scan cadence, process-subtree expansion so
 * a port opened by a child of the shell — e.g. `npm run dev` — still shows
 * up) while swapping macOS's `ps`/`lsof` for platform-native primitives:
 *
 *   - **Linux** (this runs for real on this sandbox and is tested against a
 *     real listener below): parse `/proc/net/tcp` + `/proc/net/tcp6` for
 *     sockets in `LISTEN` state (`st == 0A`) to build an inode→port map, then
 *     for each pid in the target subtree, `readlink()` every
 *     `/proc/<pid>/fd/*` looking for `socket:[<inode>]` and join through that
 *     map. Subtree expansion prefers the fast per-pid
 *     `/proc/<pid>/task/<pid>/children` file (Linux 3.5+, populated when
 *     `CONFIG_PROC_CHILDREN` is on) and falls back to a full `ppid` scan
 *     across every `/proc/<pid>/stat` for any pid where that file is unavailable.
 *   - **Windows** (cannot run or be exercised end-to-end from this Linux
 *     sandbox — see `WIRING.md`): parse `netstat -ano` for `LISTENING` lines
 *     (port + owning pid) and `wmic process get
 *     ProcessId,ParentProcessId /format:csv` for the parent map used to
 *     expand the subtree, both via the injectable `ExecFn` so the parsers
 *     themselves are fully unit-tested here against canned command output.
 *     `PLAN.md`'s wmux learning corpus (`port-scanner.ts`) is the origin of
 *     the `netstat -ano` line shape parsed by `parseNetstat`; this rewrite
 *     intentionally does NOT keep the reference's "skip ports < 1024" filter
 *     (a user's dev server can legitimately bind a low port, and upstream
 *     cmux's own scanner has no such filter) — see `ATTRIBUTION.md`.
 *
 * Design note: like the other providers, `PortScanner.scan()` is a pure
 * "scan once" method with no internal timer. `MetadataHub` (`index.ts`) owns
 * the coalesce/burst *scheduling*; `RECOMMENDED_PORT_SCAN_INTERVAL_MS` and
 * `PORT_SCAN_BURST_OFFSETS_MS` are the suggested cadence constants for it,
 * mirroring the upstream `burstOffsets` shape (`PortScanner.swift:57`).
 */

import * as fsPromises from "node:fs/promises";
import type { ExecFn } from "./exec.js";
import { nodeExec } from "./exec.js";

/** Suggested steady-state scan cadence for `MetadataHub`'s timer wheel. */
export const RECOMMENDED_PORT_SCAN_INTERVAL_MS = 3_000;
/**
 * Suggested burst-scan offsets (ms from a "kick", e.g. a cwd change or a
 * freshly spawned shell) — mirrors `PortScanner.swift`'s `burstOffsets`, which
 * catches a dev server that takes a few seconds to bind its port without
 * polling at that fast cadence forever.
 */
export const PORT_SCAN_BURST_OFFSETS_MS: readonly number[] = [500, 1_500, 3_000, 5_000, 7_500, 10_000];

// ---------------------------------------------------------------------------
// Linux
// ---------------------------------------------------------------------------

export interface ProcReader {
  readFile(path: string): Promise<string>;
  readdir(path: string): Promise<string[]>;
  readlink(path: string): Promise<string>;
}

/** Real `/proc`-backed reader. Only meaningful on Linux. */
export const nodeProcReader: ProcReader = {
  readFile: (path) => fsPromises.readFile(path, "utf-8"),
  readdir: (path) => fsPromises.readdir(path),
  readlink: (path) => fsPromises.readlink(path),
};

const LISTEN_STATE = "0A";

/**
 * Parse a `/proc/net/tcp`(6) body into a `Map<inode, port>` for sockets
 * currently in `LISTEN` state. Column layout (whitespace-separated, header
 * line skipped): `sl local_address rem_address st tx:rx tr:tm retrnsmt uid
 * timeout inode ...`. `local_address` is `<hex addr>:<hex port>`.
 */
export function parseProcNetTcp(content: string): Map<number, number> {
  const inodeToPort = new Map<number, number>();
  const lines = content.split("\n").slice(1); // skip header
  for (const line of lines) {
    const cols = line.trim().split(/\s+/);
    if (cols.length < 10) continue;
    const state = cols[3];
    if (state !== LISTEN_STATE) continue;
    const localAddress = cols[1];
    const inodeStr = cols[9];
    if (!localAddress || !inodeStr) continue;
    const colonIdx = localAddress.lastIndexOf(":");
    if (colonIdx === -1) continue;
    const portHex = localAddress.slice(colonIdx + 1);
    const port = Number.parseInt(portHex, 16);
    const inode = Number.parseInt(inodeStr, 10);
    if (!Number.isFinite(port) || !Number.isFinite(inode) || port <= 0) continue;
    inodeToPort.set(inode, port);
  }
  return inodeToPort;
}

function parsePpidFromStat(stat: string): number | null {
  // "<pid> (<comm, possibly with ') ' or parens>) <state> <ppid> ...".
  // `comm` can itself contain spaces/parens, so split on the LAST ')'.
  const closeParen = stat.lastIndexOf(")");
  if (closeParen === -1) return null;
  const rest = stat.slice(closeParen + 1).trim().split(/\s+/);
  // rest[0] = state, rest[1] = ppid
  const ppidStr = rest[1];
  if (!ppidStr) return null;
  const ppid = Number.parseInt(ppidStr, 10);
  return Number.isFinite(ppid) ? ppid : null;
}

async function readDirectChildren(pid: number, reader: ProcReader): Promise<number[] | null> {
  try {
    const raw = await reader.readFile(`/proc/${pid}/task/${pid}/children`);
    return raw
      .trim()
      .split(/\s+/)
      .filter((s) => s.length > 0)
      .map((s) => Number.parseInt(s, 10))
      .filter((n) => Number.isFinite(n));
  } catch {
    return null;
  }
}

async function listAllPids(reader: ProcReader): Promise<number[]> {
  try {
    const entries = await reader.readdir("/proc");
    return entries.map((e) => Number.parseInt(e, 10)).filter((n) => Number.isFinite(n));
  } catch {
    return [];
  }
}

/**
 * Build a full pid→children map by scanning every `/proc/<pid>/stat`. Used as
 * a fallback for any pid whose `task/<pid>/children` file is unavailable.
 * Computed lazily (at most once per `computeSubtreePids` call) and memoized
 * for the remainder of that call via the `fullMap` out-parameter cache.
 */
async function buildFullChildrenMap(reader: ProcReader): Promise<Map<number, number[]>> {
  const pids = await listAllPids(reader);
  const childrenByParent = new Map<number, number[]>();
  await Promise.all(
    pids.map(async (pid) => {
      try {
        const stat = await reader.readFile(`/proc/${pid}/stat`);
        const ppid = parsePpidFromStat(stat);
        if (ppid === null) return;
        const list = childrenByParent.get(ppid);
        if (list) list.push(pid);
        else childrenByParent.set(ppid, [pid]);
      } catch {
        // Process exited mid-scan, or unreadable — skip.
      }
    }),
  );
  return childrenByParent;
}

/**
 * Expand `rootPids` to the full set of descendant pids (roots included),
 * preferring the fast per-pid children file and falling back to a full
 * `/proc` scan (computed at most once) for any pid missing that file.
 */
export async function computeSubtreePids(rootPids: number[], reader: ProcReader = nodeProcReader): Promise<Set<number>> {
  const result = new Set<number>();
  let fullMap: Map<number, number[]> | null = null;

  const queue: number[] = [...rootPids];
  for (const pid of rootPids) result.add(pid);

  let i = 0;
  while (i < queue.length) {
    const pid = queue[i];
    i += 1;
    if (pid === undefined) continue;

    let children = await readDirectChildren(pid, reader);
    if (children === null) {
      fullMap ??= await buildFullChildrenMap(reader);
      children = fullMap.get(pid) ?? [];
    }

    for (const child of children) {
      if (!result.has(child)) {
        result.add(child);
        queue.push(child);
      }
    }
  }

  return result;
}

async function socketInodesForPid(pid: number, reader: ProcReader): Promise<Set<number>> {
  const inodes = new Set<number>();
  let fds: string[];
  try {
    fds = await reader.readdir(`/proc/${pid}/fd`);
  } catch {
    return inodes; // process exited, or fd dir unreadable (permissions).
  }
  await Promise.all(
    fds.map(async (fd) => {
      try {
        const link = await reader.readlink(`/proc/${pid}/fd/${fd}`);
        const match = /^socket:\[(\d+)\]$/.exec(link);
        if (match?.[1]) inodes.add(Number.parseInt(match[1], 10));
      } catch {
        // fd closed between readdir and readlink, or a permission race — skip.
      }
    }),
  );
  return inodes;
}

async function scanLinux(rootPids: number[], reader: ProcReader): Promise<number[]> {
  const subtree = await computeSubtreePids(rootPids, reader);

  const [tcp4, tcp6] = await Promise.all([
    reader.readFile("/proc/net/tcp").catch(() => ""),
    reader.readFile("/proc/net/tcp6").catch(() => ""),
  ]);
  const inodeToPort = new Map<number, number>([...parseProcNetTcp(tcp4), ...parseProcNetTcp(tcp6)]);
  if (inodeToPort.size === 0) return [];

  const ports = new Set<number>();
  await Promise.all(
    [...subtree].map(async (pid) => {
      const inodes = await socketInodesForPid(pid, reader);
      for (const inode of inodes) {
        const port = inodeToPort.get(inode);
        if (port !== undefined) ports.add(port);
      }
    }),
  );

  return [...ports].sort((a, b) => a - b);
}

// ---------------------------------------------------------------------------
// Windows (parsers are unit-tested here via fixtures; end-to-end behavior
// cannot be exercised from this Linux sandbox — see WIRING.md)
// ---------------------------------------------------------------------------

/**
 * Parse `netstat -ano` output into `Map<pid, ports[]>` for `LISTENING` TCP
 * lines. Lines look like:
 *   `TCP    0.0.0.0:3000    0.0.0.0:0    LISTENING    12345`
 * IPv6 lines use bracketed addresses (`[::]:3000`) — handled by taking the
 * text after the *last* colon (a bracketed IPv6 address never contains a
 * colon after its closing `]`).
 */
export function parseNetstat(output: string): Map<number, number[]> {
  const result = new Map<number, number[]>();
  for (const rawLine of output.split("\n")) {
    const line = rawLine.trim();
    if (!line.startsWith("TCP") || !line.includes("LISTENING")) continue;
    const parts = line.split(/\s+/);
    if (parts.length < 5) continue;
    const localAddr = parts[1];
    const pid = Number.parseInt(parts[parts.length - 1] ?? "", 10);
    if (!localAddr || !Number.isFinite(pid) || pid <= 0) continue;

    const colonIdx = localAddr.lastIndexOf(":");
    if (colonIdx === -1) continue;
    const port = Number.parseInt(localAddr.slice(colonIdx + 1), 10);
    if (!Number.isFinite(port)) continue;

    const existing = result.get(pid);
    if (existing) {
      if (!existing.includes(port)) existing.push(port);
    } else {
      result.set(pid, [port]);
    }
  }
  for (const ports of result.values()) ports.sort((a, b) => a - b);
  return result;
}

/**
 * Parse `wmic process get ProcessId,ParentProcessId /format:csv` output into
 * `Map<pid, ppid>`. CSV header is `Node,ParentProcessId,ProcessId`; wmic
 * emits a leading blank line and CRLF endings.
 */
export function parseWmicParentMap(output: string): Map<number, number> {
  const result = new Map<number, number>();
  const lines = output.split(/\r?\n/).filter((l) => l.trim().length > 0);
  for (const line of lines) {
    const cols = line.split(",");
    if (cols.length < 3) continue;
    // Header row: "Node,ParentProcessId,ProcessId" — skip.
    if (cols[1] === "ParentProcessId") continue;
    const ppid = Number.parseInt(cols[1] ?? "", 10);
    const pid = Number.parseInt(cols[2] ?? "", 10);
    if (!Number.isFinite(ppid) || !Number.isFinite(pid)) continue;
    result.set(pid, ppid);
  }
  return result;
}

/** Expand `rootPids` to their full descendant set using a pid→ppid map. */
export function expandWindowsSubtree(rootPids: number[], parentMap: Map<number, number>): Set<number> {
  const childrenByParent = new Map<number, number[]>();
  for (const [pid, ppid] of parentMap) {
    const list = childrenByParent.get(ppid);
    if (list) list.push(pid);
    else childrenByParent.set(ppid, [pid]);
  }

  const result = new Set<number>(rootPids);
  const queue = [...rootPids];
  let i = 0;
  while (i < queue.length) {
    const pid = queue[i];
    i += 1;
    for (const child of childrenByParent.get(pid ?? -1) ?? []) {
      if (!result.has(child)) {
        result.add(child);
        queue.push(child);
      }
    }
  }
  return result;
}

async function scanWindows(rootPids: number[], exec: ExecFn): Promise<number[]> {
  const [netstatResult, wmicResult] = await Promise.all([
    exec("netstat", ["-ano"], { timeoutMs: 10_000 }),
    exec("wmic", ["process", "get", "ProcessId,ParentProcessId", "/format:csv"], { timeoutMs: 10_000 }),
  ]);
  if (netstatResult.code !== 0) return [];

  const portsByPid = parseNetstat(netstatResult.stdout);
  const parentMap = wmicResult.code === 0 ? parseWmicParentMap(wmicResult.stdout) : new Map<number, number>();
  const subtree = expandWindowsSubtree(rootPids, parentMap);

  const ports = new Set<number>();
  for (const [pid, pidPorts] of portsByPid) {
    if (subtree.has(pid)) {
      for (const port of pidPorts) ports.add(port);
    }
  }
  return [...ports].sort((a, b) => a - b);
}

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

export interface PortScannerOptions {
  /** Defaults to `process.platform`; override for tests. */
  platform?: NodeJS.Platform;
  proc?: ProcReader;
  exec?: ExecFn;
}

export class PortScanner {
  private readonly platform: NodeJS.Platform;
  private readonly proc: ProcReader;
  private readonly exec: ExecFn;

  constructor(options: PortScannerOptions = {}) {
    this.platform = options.platform ?? process.platform;
    this.proc = options.proc ?? nodeProcReader;
    this.exec = options.exec ?? nodeExec;
  }

  /**
   * Enumerate distinct LISTEN TCP ports owned by the process subtree rooted
   * at `rootPids` (the roots are included in the subtree). Returns `[]` on
   * unsupported platforms (currently anything but linux/win32) rather than
   * throwing, since a metadata provider failing should never take down a
   * sidebar row.
   */
  async scan(rootPids: number[]): Promise<number[]> {
    if (rootPids.length === 0) return [];
    if (this.platform === "win32") return scanWindows(rootPids, this.exec);
    if (this.platform === "linux") return scanLinux(rootPids, this.proc);
    return [];
  }
}
