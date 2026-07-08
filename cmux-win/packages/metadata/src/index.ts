/**
 * `MetadataHub` — composes the git/PR/ports/cwd providers into one
 * subscription per workspace/surface, backed by a **single timer wheel**
 * rather than one `setInterval` per provider per workspace. `PLAN.md` calls
 * out "N concurrent event-poll loops" as a named dead-end (see the Windows
 * pitfalls list inherited from the wmux corpus); with dozens of sidebar rows
 * each running independent git+PR+ports timers, that dead-end reproduces
 * itself immediately. Instead, one recurring tick walks every active
 * subscription, asks each provider "are you due?", and only shells out for
 * the ones that are — see `tick()`.
 *
 * Emission is diffed and throttled: a subscription's listener is only called
 * when the merged `{git, pr, ports, cwd}` snapshot actually changed since the
 * last call, and calls are spaced at least `emitThrottleMs` apart so a burst
 * of near-simultaneous provider updates (e.g. a cwd change that immediately
 * invalidates both git and ports) collapses into one callback instead of one
 * per field.
 */

import type { Clock, TimerHandle } from "./clock.js";
import { systemClock, withJitter } from "./clock.js";
import type { GitStatusProvider, GitStatusSnapshot } from "./git.js";
import { RECOMMENDED_GIT_POLL_INTERVAL_MS } from "./git.js";
import type { PrSnapshot, PRStatusProvider } from "./pr.js";
import { RECOMMENDED_PR_POLL_INTERVAL_MS, RECOMMENDED_PR_POLL_JITTER_RATIO } from "./pr.js";
import type { PortScanner } from "./ports.js";
import { PORT_SCAN_BURST_OFFSETS_MS, RECOMMENDED_PORT_SCAN_INTERVAL_MS } from "./ports.js";
import type { CwdSnapshot, CwdTracker } from "./cwd.js";

export interface MetadataSnapshot {
  /** `undefined` = not polled yet; `null` = polled, not inside a git repo. */
  git?: GitStatusSnapshot | null;
  /** `undefined` = not polled yet (or `gh` unavailable); `null` = polled, no linked PR. */
  pr?: PrSnapshot | null;
  /** `undefined` = not scanned yet. */
  ports?: number[];
  /** `undefined` = unknown yet. */
  cwd?: string;
}

export type MetadataListener = (snapshot: Readonly<MetadataSnapshot>) => void;

export interface WorkspaceMetadataInput {
  cwd: string;
  rootPid: number;
  /** Passed through to `PortScanner`; defaults to `process.platform`. */
  platform?: NodeJS.Platform;
}

export interface MetadataHubOptions {
  git?: GitStatusProvider;
  pr?: PRStatusProvider;
  ports?: PortScanner;
  cwdTracker?: CwdTracker;
  clock?: Clock;
  /** Timer-wheel granularity. Default 500ms. */
  tickIntervalMs?: number;
  /** Minimum time between listener calls for the same subscription. Default 200ms. */
  emitThrottleMs?: number;
  gitIntervalMs?: number;
  prIntervalMs?: number;
  prJitterRatio?: number;
  portsIntervalMs?: number;
  /** Linux `/proc` cwd-fallback poll cadence (only used when no OSC hint arrives). Default 2000ms. */
  cwdFallbackIntervalMs?: number;
  random?: () => number;
}

interface InFlight {
  git: boolean;
  pr: boolean;
  ports: boolean;
  cwd: boolean;
}

interface Subscription {
  workspaceId: string;
  cwd: string;
  rootPid: number;
  platform: NodeJS.Platform | undefined;
  listener: MetadataListener;
  current: MetadataSnapshot;
  lastEmitted: MetadataSnapshot | null;
  lastEmitAt: number;
  nextGitDueAt: number;
  nextPrDueAt: number;
  nextPortsDueAt: number;
  nextCwdDueAt: number;
  portsBurstQueue: number[]; // absolute due-times (ms), consumed as they fire
  inFlight: InFlight;
  lastPrKey: string | null; // `${repoRoot}#${branch}` — re-polls PR immediately when this changes
}

function snapshotsEqual(a: MetadataSnapshot, b: MetadataSnapshot): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

export class MetadataHub {
  private readonly git: GitStatusProvider | null;
  private readonly pr: PRStatusProvider | null;
  private readonly ports: PortScanner | null;
  private readonly cwdTracker: CwdTracker | null;
  private readonly clock: Clock;
  private readonly random: () => number;

  private readonly tickIntervalMs: number;
  private readonly emitThrottleMs: number;
  private readonly gitIntervalMs: number;
  private readonly prIntervalMs: number;
  private readonly prJitterRatio: number;
  private readonly portsIntervalMs: number;
  private readonly cwdFallbackIntervalMs: number;

  private readonly subscriptions = new Map<string, Subscription>();
  private timer: TimerHandle | null = null;
  private disposed = false;
  private ticking = false;

  constructor(options: MetadataHubOptions = {}) {
    this.git = options.git ?? null;
    this.pr = options.pr ?? null;
    this.ports = options.ports ?? null;
    this.cwdTracker = options.cwdTracker ?? null;
    this.clock = options.clock ?? systemClock;
    this.random = options.random ?? Math.random;

    this.tickIntervalMs = options.tickIntervalMs ?? 500;
    this.emitThrottleMs = options.emitThrottleMs ?? 200;
    this.gitIntervalMs = options.gitIntervalMs ?? RECOMMENDED_GIT_POLL_INTERVAL_MS;
    this.prIntervalMs = options.prIntervalMs ?? RECOMMENDED_PR_POLL_INTERVAL_MS;
    this.prJitterRatio = options.prJitterRatio ?? RECOMMENDED_PR_POLL_JITTER_RATIO;
    this.portsIntervalMs = options.portsIntervalMs ?? RECOMMENDED_PORT_SCAN_INTERVAL_MS;
    this.cwdFallbackIntervalMs = options.cwdFallbackIntervalMs ?? 2_000;

    this.scheduleTick();
  }

  /** Begin tracking a workspace/surface. Replaces any existing subscription for `workspaceId`. */
  subscribe(workspaceId: string, input: WorkspaceMetadataInput, listener: MetadataListener): void {
    const now = this.clock.now();
    this.subscriptions.set(workspaceId, {
      workspaceId,
      cwd: input.cwd,
      rootPid: input.rootPid,
      platform: input.platform,
      listener,
      current: { cwd: input.cwd },
      lastEmitted: null,
      lastEmitAt: 0,
      nextGitDueAt: now,
      nextPrDueAt: now,
      nextPortsDueAt: now,
      nextCwdDueAt: now,
      portsBurstQueue: [],
      inFlight: { git: false, pr: false, ports: false, cwd: false },
      lastPrKey: null,
    });
  }

  /** Update a subscription's tracked cwd and/or root pid (e.g. surface respawned, or an explicit cwd override). */
  update(workspaceId: string, patch: Partial<WorkspaceMetadataInput>): void {
    const sub = this.subscriptions.get(workspaceId);
    if (!sub) return;
    const now = this.clock.now();
    if (patch.cwd !== undefined && patch.cwd !== sub.cwd) {
      sub.cwd = patch.cwd;
      sub.current.cwd = patch.cwd;
      sub.nextGitDueAt = now;
      this.kickPortsLocked(sub, now);
    }
    if (patch.rootPid !== undefined && patch.rootPid !== sub.rootPid) {
      sub.rootPid = patch.rootPid;
      this.kickPortsLocked(sub, now);
    }
    if (patch.platform !== undefined) sub.platform = patch.platform;
  }

  /**
   * Feed a chunk of raw PTY output so `CwdTracker` can extract OSC 7 / OSC
   * 9;9 hints. When a hint changes the tracked cwd, git relocates and a port
   * burst-scan is kicked on the next tick.
   */
  ingest(workspaceId: string, chunk: string): void {
    const sub = this.subscriptions.get(workspaceId);
    if (!sub || !this.cwdTracker) return;
    const hint = this.cwdTracker.ingest(workspaceId, chunk);
    if (hint) this.applyCwdHint(sub, hint);
  }

  /** Manually trigger a port burst-scan for a workspace (e.g. "new process detected"). */
  kickPorts(workspaceId: string): void {
    const sub = this.subscriptions.get(workspaceId);
    if (!sub) return;
    this.kickPortsLocked(sub, this.clock.now());
  }

  unsubscribe(workspaceId: string): void {
    this.subscriptions.delete(workspaceId);
    this.cwdTracker?.dispose(workspaceId);
  }

  disposeAll(): void {
    this.disposed = true;
    if (this.timer !== null) {
      this.clock.clearTimeout(this.timer);
      this.timer = null;
    }
    this.subscriptions.clear();
    this.cwdTracker?.disposeAll();
  }

  /**
   * Run one tick's worth of due polls immediately and wait for them to
   * settle. Exposed primarily for tests (avoids fighting real/fake timers);
   * production code should just let the internal wheel run.
   */
  async forceTick(): Promise<void> {
    await this.tick();
  }

  // -------------------------------------------------------------------
  // Internals
  // -------------------------------------------------------------------

  private applyCwdHint(sub: Subscription, hint: CwdSnapshot): void {
    if (hint.cwd === sub.cwd) return;
    sub.cwd = hint.cwd;
    sub.current.cwd = hint.cwd;
    const now = this.clock.now();
    sub.nextGitDueAt = now;
    this.kickPortsLocked(sub, now);
  }

  private kickPortsLocked(sub: Subscription, now: number): void {
    sub.nextPortsDueAt = now;
    sub.portsBurstQueue = PORT_SCAN_BURST_OFFSETS_MS.map((offset) => now + offset);
  }

  private scheduleTick(): void {
    if (this.disposed) return;
    this.timer = this.clock.setTimeout(() => {
      void this.tick().finally(() => this.scheduleTick());
    }, this.tickIntervalMs);
  }

  private async tick(): Promise<void> {
    if (this.ticking) return;
    this.ticking = true;
    try {
      const now = this.clock.now();
      const work: Array<Promise<void>> = [];
      for (const sub of this.subscriptions.values()) {
        work.push(this.pollGitIfDue(sub, now));
        work.push(this.pollPortsIfDue(sub, now));
        work.push(this.pollCwdFallbackIfDue(sub, now));
      }
      await Promise.all(work);
      // PR polling depends on the (possibly just-updated) git snapshot, so it
      // runs in a second wave.
      const prWork: Array<Promise<void>> = [];
      for (const sub of this.subscriptions.values()) {
        prWork.push(this.pollPrIfDue(sub, this.clock.now()));
      }
      await Promise.all(prWork);

      for (const sub of this.subscriptions.values()) {
        this.maybeEmit(sub);
      }
    } finally {
      this.ticking = false;
    }
  }

  private async pollGitIfDue(sub: Subscription, now: number): Promise<void> {
    if (!this.git || sub.inFlight.git || now < sub.nextGitDueAt) return;
    sub.inFlight.git = true;
    try {
      const snapshot = await this.git.poll(sub.cwd);
      sub.current.git = snapshot;
      sub.nextGitDueAt = this.clock.now() + this.gitIntervalMs;

      const prKey = snapshot ? `${snapshot.repoRoot}#${snapshot.detached ? "" : snapshot.branch}` : null;
      if (prKey !== sub.lastPrKey) {
        sub.lastPrKey = prKey;
        sub.nextPrDueAt = this.clock.now();
      }
    } finally {
      sub.inFlight.git = false;
    }
  }

  private async pollPrIfDue(sub: Subscription, now: number): Promise<void> {
    if (!this.pr || sub.inFlight.pr || now < sub.nextPrDueAt) return;
    const git = sub.current.git;
    if (!git || git.detached) {
      // No usable branch to resolve a PR for; try again on the normal cadence.
      sub.nextPrDueAt = now + this.prIntervalMs;
      return;
    }
    sub.inFlight.pr = true;
    try {
      sub.current.pr = await this.pr.poll(git.repoRoot, git.branch);
      sub.nextPrDueAt = this.clock.now() + withJitter(this.prIntervalMs, this.prJitterRatio, this.random);
    } finally {
      sub.inFlight.pr = false;
    }
  }

  private async pollPortsIfDue(sub: Subscription, now: number): Promise<void> {
    if (!this.ports || sub.inFlight.ports || now < sub.nextPortsDueAt) return;
    sub.inFlight.ports = true;
    try {
      sub.current.ports = await this.ports.scan([sub.rootPid]);
      const nextBurst = sub.portsBurstQueue.find((t) => t > now);
      sub.portsBurstQueue = sub.portsBurstQueue.filter((t) => t > now);
      sub.nextPortsDueAt = nextBurst ?? this.clock.now() + this.portsIntervalMs;
    } finally {
      sub.inFlight.ports = false;
    }
  }

  private async pollCwdFallbackIfDue(sub: Subscription, now: number): Promise<void> {
    if (!this.cwdTracker || sub.inFlight.cwd || now < sub.nextCwdDueAt) return;
    sub.inFlight.cwd = true;
    try {
      const hint = await this.cwdTracker.pollProc(sub.rootPid, sub.platform ?? process.platform);
      if (hint) this.applyCwdHint(sub, hint);
      sub.nextCwdDueAt = this.clock.now() + this.cwdFallbackIntervalMs;
    } finally {
      sub.inFlight.cwd = false;
    }
  }

  private maybeEmit(sub: Subscription): void {
    const now = this.clock.now();
    if (sub.lastEmitted && snapshotsEqual(sub.current, sub.lastEmitted)) return;
    if (now - sub.lastEmitAt < this.emitThrottleMs) return;
    const snapshot: MetadataSnapshot = { ...sub.current };
    sub.lastEmitted = snapshot;
    sub.lastEmitAt = now;
    sub.listener(snapshot);
  }
}

export type { GitStatusProviderOptions, GitStatusSnapshot } from "./git.js";
export { GitStatusProvider, RECOMMENDED_GIT_POLL_INTERVAL_MS } from "./git.js";

export type { PRStatusProviderOptions, PrChecksStatus, PrSnapshot, PrState } from "./pr.js";
export { PRStatusProvider, RECOMMENDED_PR_POLL_INTERVAL_MS, RECOMMENDED_PR_POLL_JITTER_RATIO } from "./pr.js";

export type { PortScannerOptions, ProcReader } from "./ports.js";
export {
  PORT_SCAN_BURST_OFFSETS_MS,
  PortScanner,
  RECOMMENDED_PORT_SCAN_INTERVAL_MS,
  computeSubtreePids,
  expandWindowsSubtree,
  nodeProcReader,
  parseNetstat,
  parseProcNetTcp,
  parseWmicParentMap,
} from "./ports.js";

export type { CwdSnapshot, CwdSource, CwdTrackerOptions, OscCwdParserOptions, ProcCwdReader } from "./cwd.js";
export {
  CwdTracker,
  OscCwdParser,
  decodePercentEncoding,
  nodeProcCwdReader,
  parseFileUrl,
  pollProcCwd,
  pollWindowsCwd,
} from "./cwd.js";

export type { Clock, TimerHandle } from "./clock.js";
export { systemClock, withJitter } from "./clock.js";

export type { ExecFn, ExecOptions, ExecResult } from "./exec.js";
export { isExecSuccess, isSpawnFailure, nodeExec } from "./exec.js";
