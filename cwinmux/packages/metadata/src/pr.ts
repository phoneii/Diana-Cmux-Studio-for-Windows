/**
 * Pull-request status polling via the GitHub CLI (`gh`).
 *
 * Upstream cmux resolves PR status through a direct GitHub REST client
 * embedded in the macOS app (`PullRequestProbeService+Fetch.swift`) and only
 * tracks a three-state lifecycle (`open` / `merged` / `closed` — no `draft`,
 * no CI-check rollup; see `WIRING.md` for the full upstream-parity note).
 * cmux-win does not embed a GitHub API client, so this provider shells out to
 * `gh pr view --json number,state,statusCheckRollup,url,isDraft`, which the
 * user is expected to have installed and authenticated (the repo's top-level
 * PLAN.md already lists "gh auth" as an M0 prereq check). `gh` presence is
 * feature-detected once and cached; when absent the provider is permanently
 * disabled for its lifetime (no per-poll `ENOENT` spam).
 *
 * Design notes:
 *   - Like `GitStatusProvider`, this is a pure "poll once" class with no
 *     internal timer; `MetadataHub` decides cadence.
 *   - `RECOMMENDED_PR_POLL_INTERVAL_MS` + jitter (see `clock.ts`) is the
 *     suggested steady-state cadence so many workspaces polling PRs don't all
 *     hit the GitHub API in lockstep — GitHub's REST/GraphQL rate limits are
 *     shared per token, and `gh` itself is a thin, un-cached wrapper around
 *     them.
 *   - A `minIntervalMs` floor (independent of whatever cadence the caller
 *     actually uses) guards against a misbehaving caller hammering `gh` — a
 *     call within the floor returns the last cached snapshot for that repo
 *     root instead of shelling out again.
 */

import type { ExecFn } from "./exec.js";
import { isExecSuccess, isSpawnFailure, nodeExec } from "./exec.js";
import type { Clock } from "./clock.js";
import { systemClock } from "./clock.js";

export type PrState = "open" | "merged" | "closed" | "draft";
export type PrChecksStatus = "pass" | "fail" | "pending" | "none";

export interface PrSnapshot {
  number: number;
  state: PrState;
  checks: PrChecksStatus;
  url: string;
}

export interface PRStatusProviderOptions {
  exec?: ExecFn;
  clock?: Pick<Clock, "now">;
  /** Per-`gh` subprocess timeout. Default 10000ms. */
  timeoutMs?: number;
  /** Rate-limit floor per repo root, independent of caller cadence. Default 30000ms. */
  minIntervalMs?: number;
}

/** Suggested steady-state poll cadence for `MetadataHub`'s timer wheel. */
export const RECOMMENDED_PR_POLL_INTERVAL_MS = 60_000;
/** Suggested jitter ratio to pair with `RECOMMENDED_PR_POLL_INTERVAL_MS` (see `withJitter`). */
export const RECOMMENDED_PR_POLL_JITTER_RATIO = 0.15;

interface GhRolloutCheck {
  // Check-run shape (`CheckRun` in gh's statusCheckRollup union).
  status?: string; // QUEUED | IN_PROGRESS | COMPLETED | ...
  conclusion?: string | null; // SUCCESS | FAILURE | CANCELLED | SKIPPED | ...
  // Status-context shape (`StatusContext`).
  state?: string; // SUCCESS | FAILURE | ERROR | PENDING | EXPECTED
}

interface GhPrView {
  number: number;
  state: string; // OPEN | CLOSED | MERGED
  url: string;
  isDraft?: boolean;
  statusCheckRollup?: GhRolloutCheck[] | null;
}

const FAILURE_STATES = new Set(["FAILURE", "ERROR", "CANCELLED", "TIMED_OUT", "ACTION_REQUIRED", "STARTUP_FAILURE"]);
const PENDING_STATES = new Set(["QUEUED", "IN_PROGRESS", "PENDING", "EXPECTED", "WAITING", "REQUESTED"]);
const SUCCESS_STATES = new Set(["SUCCESS", "NEUTRAL", "SKIPPED"]);

function mapChecks(rollup: GhRolloutCheck[] | null | undefined): PrChecksStatus {
  if (!rollup || rollup.length === 0) return "none";

  let sawPending = false;
  for (const check of rollup) {
    // Check-run: still running.
    if (check.status && check.status !== "COMPLETED") {
      sawPending = true;
      continue;
    }
    const outcome = (check.conclusion ?? check.state ?? "").toUpperCase();
    if (FAILURE_STATES.has(outcome)) return "fail";
    if (PENDING_STATES.has(outcome)) sawPending = true;
    else if (!SUCCESS_STATES.has(outcome) && outcome !== "") sawPending = true;
  }
  return sawPending ? "pending" : "pass";
}

function mapState(raw: string, isDraft: boolean | undefined): PrState {
  const normalized = raw.trim().toUpperCase();
  if (normalized === "OPEN") return isDraft ? "draft" : "open";
  if (normalized === "MERGED") return "merged";
  return "closed";
}

interface CacheEntry {
  snapshot: PrSnapshot | null;
  polledAt: number;
}

export class PRStatusProvider {
  private readonly exec: ExecFn;
  private readonly clock: Pick<Clock, "now">;
  private readonly timeoutMs: number;
  private readonly minIntervalMs: number;
  private readonly cache = new Map<string, CacheEntry>();
  private ghAvailable: boolean | null = null;
  private ghAvailabilityCheck: Promise<boolean> | null = null;

  constructor(options: PRStatusProviderOptions = {}) {
    this.exec = options.exec ?? nodeExec;
    this.clock = options.clock ?? systemClock;
    this.timeoutMs = options.timeoutMs ?? 10_000;
    this.minIntervalMs = options.minIntervalMs ?? 30_000;
  }

  /** Feature-detect `gh` once; cached for this provider instance's lifetime. */
  async isAvailable(): Promise<boolean> {
    if (this.ghAvailable !== null) return this.ghAvailable;
    if (!this.ghAvailabilityCheck) {
      this.ghAvailabilityCheck = this.exec("gh", ["--version"], { timeoutMs: this.timeoutMs }).then((result) => {
        this.ghAvailable = !isSpawnFailure(result) && isExecSuccess(result);
        return this.ghAvailable;
      });
    }
    return this.ghAvailabilityCheck;
  }

  /**
   * Resolve the PR linked to the branch currently checked out at `repoRoot`.
   * Returns `null` when `gh` is unavailable, the branch has no linked PR, or
   * the lookup failed. `branch` is accepted for cache-keying and to let
   * callers skip the call entirely on a detached HEAD (this provider does
   * not itself require it — `gh pr view` infers the branch from `repoRoot`).
   */
  async poll(repoRoot: string, branch: string | null): Promise<PrSnapshot | null> {
    void branch; // reserved for cache-key namespacing by call sites; gh infers branch itself.
    if (!(await this.isAvailable())) return null;

    const cached = this.cache.get(repoRoot);
    const now = this.clock.now();
    if (cached && now - cached.polledAt < this.minIntervalMs) {
      return cached.snapshot;
    }

    const result = await this.exec(
      "gh",
      ["pr", "view", "--json", "number,state,statusCheckRollup,url,isDraft"],
      { cwd: repoRoot, timeoutMs: this.timeoutMs },
    );

    if (!isExecSuccess(result)) {
      // No PR for this branch, not a repo `gh` recognizes, network error, etc.
      // All non-zero exits are treated the same: "no PR to report right now".
      this.cache.set(repoRoot, { snapshot: null, polledAt: now });
      return null;
    }

    let parsed: GhPrView;
    try {
      parsed = JSON.parse(result.stdout) as GhPrView;
    } catch {
      this.cache.set(repoRoot, { snapshot: null, polledAt: now });
      return null;
    }

    const snapshot: PrSnapshot = {
      number: parsed.number,
      state: mapState(parsed.state, parsed.isDraft),
      checks: mapChecks(parsed.statusCheckRollup),
      url: parsed.url,
    };
    this.cache.set(repoRoot, { snapshot, polledAt: now });
    return snapshot;
  }
}
