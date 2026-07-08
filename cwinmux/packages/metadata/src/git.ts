/**
 * Git branch/status polling for the cmux-win sidebar.
 *
 * Semantics ported from upstream cmux's git metadata surface (behavioral spec
 * pinned at `bd0b24b`), notably `Sources/GitStatusProvider.swift` (repo-root
 * resolution shape, `status --porcelain=v1 -z` parsing, rename-entry
 * second-path consumption) and the polling-cadence research summarized in
 * `WIRING.md`. Deviations from upstream (this package adds ahead/behind
 * counts and per-category dirty counts that upstream's sidebar does not
 * surface) are called out in `ATTRIBUTION.md` / `WIRING.md` — this is new
 * cmux-win code, not a line-for-line port, so it carries no MIT attribution.
 *
 * Design notes:
 *   - `GitStatusProvider` is a pure poll-once class: `poll(cwd)` runs a
 *     handful of `git` subprocesses and returns a snapshot, or `null` when
 *     `cwd` is not inside a git repository. It owns no timer; `MetadataHub`
 *     (`index.ts`) is the single timer wheel that decides *when* to call
 *     `poll()` for each subscribed surface.
 *   - Repo-root resolution (`git rev-parse --path-format=absolute
 *     --show-toplevel --git-dir --git-common-dir`) is cached per input `cwd`
 *     string for `cacheTtlMs` so a fast poll cadence doesn't re-shell-out for
 *     that on every tick. Worktrees are detected because a linked worktree's
 *     `--git-dir` (`<main>/.git/worktrees/<name>`) differs from its
 *     `--git-common-dir` (`<main>/.git`); a normal clone has the two equal.
 *   - All `git` invocations pass `--path-format=absolute` / operate from an
 *     already-resolved repo root, and results are treated as opaque UTF-8
 *     strings — no manual POSIX/Windows path-separator surgery is needed
 *     because Git for Windows normalizes `rev-parse` output to forward
 *     slashes the same way Git on Linux does. `normalizeGitPath` still exists
 *     as a defensive backslash-to-forward-slash pass for any exec fixture
 *     (tests, or an unusual git build) that emits native Windows separators.
 */

import type { ExecFn, ExecResult } from "./exec.js";
import { nodeExec } from "./exec.js";
import type { Clock } from "./clock.js";
import { systemClock } from "./clock.js";

export interface GitStatusSnapshot {
  /** Worktree root (the directory `git status` operates relative to). */
  repoRoot: string;
  /** This worktree's own `.git` directory (may be a linked-worktree dir). */
  gitDir: string;
  /** Shared `.git` directory across all worktrees of this repository. */
  commonDir: string;
  /** True when `gitDir !== commonDir` (a linked `git worktree add` checkout). */
  isWorktree: boolean;
  /** Branch name, or the short SHA when `detached` is true. */
  branch: string;
  detached: boolean;
  /** True when the worktree has any staged, unstaged, or untracked change. */
  dirty: boolean;
  staged: number;
  unstaged: number;
  untracked: number;
  /** Commits on HEAD not yet on the upstream. `null` when there is no upstream. */
  ahead: number | null;
  /** Commits on the upstream not yet on HEAD. `null` when there is no upstream. */
  behind: number | null;
  /** e.g. `"origin/main"`, or `null` when the branch has no upstream configured. */
  upstream: string | null;
}

export interface GitStatusProviderOptions {
  exec?: ExecFn;
  clock?: Pick<Clock, "now">;
  /** Per-`git` subprocess timeout. Default 5000ms. */
  timeoutMs?: number;
  /** How long a resolved (or negative) repo-root lookup stays cached. Default 15000ms. */
  cacheTtlMs?: number;
}

/** Suggested steady-state poll cadence for `MetadataHub`'s timer wheel. */
export const RECOMMENDED_GIT_POLL_INTERVAL_MS = 2_000;

interface RepoRootCacheEntry {
  resolvedAt: number;
  repo: null | { repoRoot: string; gitDir: string; commonDir: string; isWorktree: boolean };
}

/** Normalize backslashes to forward slashes defensively (see file header). */
function normalizeGitPath(p: string): string {
  return p.replace(/\\/g, "/");
}

function firstLine(stdout: string): string {
  return stdout.split(/\r?\n/, 1)[0] ?? "";
}

export class GitStatusProvider {
  private readonly exec: ExecFn;
  private readonly clock: Pick<Clock, "now">;
  private readonly timeoutMs: number;
  private readonly cacheTtlMs: number;
  private readonly repoRootCache = new Map<string, RepoRootCacheEntry>();

  constructor(options: GitStatusProviderOptions = {}) {
    this.exec = options.exec ?? nodeExec;
    this.clock = options.clock ?? systemClock;
    this.timeoutMs = options.timeoutMs ?? 5_000;
    this.cacheTtlMs = options.cacheTtlMs ?? 15_000;
  }

  /** Drop cached repo-root resolution for `cwd`, or every cwd when omitted. */
  clearCache(cwd?: string): void {
    if (cwd === undefined) {
      this.repoRootCache.clear();
    } else {
      this.repoRootCache.delete(cwd);
    }
  }

  /** Poll once. Returns `null` when `cwd` is not inside a git repository. */
  async poll(cwd: string): Promise<GitStatusSnapshot | null> {
    const repo = await this.resolveRepo(cwd);
    if (!repo) return null;

    const [branchInfo, upstreamInfo, statusCounts] = await Promise.all([
      this.resolveBranch(repo.repoRoot),
      this.resolveUpstream(repo.repoRoot),
      this.resolveStatusCounts(repo.repoRoot),
    ]);

    return {
      repoRoot: repo.repoRoot,
      gitDir: repo.gitDir,
      commonDir: repo.commonDir,
      isWorktree: repo.isWorktree,
      branch: branchInfo.branch,
      detached: branchInfo.detached,
      dirty: statusCounts.staged + statusCounts.unstaged + statusCounts.untracked > 0,
      staged: statusCounts.staged,
      unstaged: statusCounts.unstaged,
      untracked: statusCounts.untracked,
      ahead: upstreamInfo.ahead,
      behind: upstreamInfo.behind,
      upstream: upstreamInfo.upstream,
    };
  }

  private async resolveRepo(
    cwd: string,
  ): Promise<{ repoRoot: string; gitDir: string; commonDir: string; isWorktree: boolean } | null> {
    const cached = this.repoRootCache.get(cwd);
    const now = this.clock.now();
    if (cached && now - cached.resolvedAt < this.cacheTtlMs) {
      return cached.repo;
    }

    const result = await this.git(cwd, [
      "rev-parse",
      "--path-format=absolute",
      "--show-toplevel",
      "--git-dir",
      "--git-common-dir",
    ]);

    if (result.code !== 0) {
      this.repoRootCache.set(cwd, { resolvedAt: now, repo: null });
      return null;
    }

    const lines = result.stdout.split(/\r?\n/).filter((l) => l.length > 0);
    const [rawRoot, rawGitDir, rawCommonDir] = lines;
    if (!rawRoot || !rawGitDir || !rawCommonDir) {
      this.repoRootCache.set(cwd, { resolvedAt: now, repo: null });
      return null;
    }

    const repoRoot = normalizeGitPath(rawRoot);
    const gitDir = normalizeGitPath(rawGitDir);
    const commonDir = normalizeGitPath(rawCommonDir);
    const repo = { repoRoot, gitDir, commonDir, isWorktree: gitDir !== commonDir };
    this.repoRootCache.set(cwd, { resolvedAt: now, repo });
    return repo;
  }

  private async resolveBranch(repoRoot: string): Promise<{ branch: string; detached: boolean }> {
    const symbolic = await this.git(repoRoot, ["symbolic-ref", "--short", "-q", "HEAD"]);
    if (symbolic.code === 0) {
      const branch = firstLine(symbolic.stdout).trim();
      if (branch) return { branch, detached: false };
    }

    // Detached HEAD (or an unborn branch with a dangling ref we couldn't
    // resolve — fall back to a short SHA; an empty result here means the repo
    // truly has no commits and no symbolic HEAD, which we surface as "HEAD").
    const short = await this.git(repoRoot, ["rev-parse", "--short", "HEAD"]);
    const sha = firstLine(short.stdout).trim();
    return { branch: sha || "HEAD", detached: true };
  }

  private async resolveUpstream(
    repoRoot: string,
  ): Promise<{ upstream: string | null; ahead: number | null; behind: number | null }> {
    const upstreamResult = await this.git(repoRoot, [
      "rev-parse",
      "--abbrev-ref",
      "--symbolic-full-name",
      "@{u}",
    ]);
    if (upstreamResult.code !== 0) {
      return { upstream: null, ahead: null, behind: null };
    }
    const upstream = firstLine(upstreamResult.stdout).trim();
    if (!upstream) {
      return { upstream: null, ahead: null, behind: null };
    }

    const counts = await this.git(repoRoot, ["rev-list", "--left-right", "--count", "HEAD...@{u}"]);
    if (counts.code !== 0) {
      return { upstream, ahead: null, behind: null };
    }
    const match = firstLine(counts.stdout).trim().match(/^(\d+)\s+(\d+)$/);
    if (!match) {
      return { upstream, ahead: null, behind: null };
    }
    return { upstream, ahead: Number(match[1]), behind: Number(match[2]) };
  }

  private async resolveStatusCounts(
    repoRoot: string,
  ): Promise<{ staged: number; unstaged: number; untracked: number }> {
    const result = await this.git(repoRoot, ["status", "--porcelain=v1", "-z"]);
    if (result.code !== 0 || !result.stdout) {
      return { staged: 0, unstaged: 0, untracked: 0 };
    }

    let staged = 0;
    let unstaged = 0;
    let untracked = 0;
    const entries = result.stdout.split("\0").filter((entry) => entry.length > 0);

    let i = 0;
    while (i < entries.length) {
      const entry = entries[i];
      if (!entry || entry.length < 3) {
        i += 1;
        continue;
      }
      const indexStatus = entry[0] as string;
      const workTreeStatus = entry[1] as string;
      // Renamed/copied entries carry a second (old-path) NUL-delimited field
      // that must be skipped, not double-counted as its own status entry.
      const usesSecondPath = indexStatus === "R" || workTreeStatus === "R" || indexStatus === "C" || workTreeStatus === "C";
      i += usesSecondPath ? 2 : 1;

      if (indexStatus === "?" && workTreeStatus === "?") {
        untracked += 1;
        continue;
      }
      if (indexStatus === "!" && workTreeStatus === "!") {
        // Ignored — not staged, unstaged, or untracked.
        continue;
      }
      if (indexStatus !== " ") staged += 1;
      if (workTreeStatus !== " ") unstaged += 1;
    }

    return { staged, unstaged, untracked };
  }

  private git(cwd: string, args: string[]): Promise<ExecResult> {
    return this.exec("git", args, { cwd, timeoutMs: this.timeoutMs });
  }
}
