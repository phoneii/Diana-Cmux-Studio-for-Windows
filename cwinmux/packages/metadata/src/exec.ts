/**
 * Injectable process-execution primitive shared by every metadata provider.
 *
 * Every provider in this package (`git.ts`, `pr.ts`, `ports.ts`) takes an
 * `ExecFn` instead of calling `child_process` directly, so tests can fixture
 * subprocess output deterministically (including Windows-only tools like
 * `netstat`/`wmic` that cannot run on this Linux sandbox) without spawning
 * anything.
 */

import { execFile } from "node:child_process";

export interface ExecOptions {
  /** Working directory for the spawned process. */
  cwd?: string;
  /** Kill the process and resolve with a failure result after this many ms. */
  timeoutMs?: number;
  /** Environment to spawn with. Defaults to the current process environment. */
  env?: NodeJS.ProcessEnv;
}

export interface ExecResult {
  stdout: string;
  stderr: string;
  /**
   * Process exit code. `null` when the process could not be spawned at all
   * (e.g. the executable does not exist — `ENOENT`), which callers use to
   * distinguish "tool not installed" from "tool ran and failed".
   */
  code: number | null;
}

export type ExecFn = (command: string, args: string[], options?: ExecOptions) => Promise<ExecResult>;

const DEFAULT_TIMEOUT_MS = 10_000;
const DEFAULT_MAX_BUFFER = 16 * 1024 * 1024;

/**
 * Real `child_process.execFile`-backed `ExecFn`. This is the only place in
 * the package that touches an actual subprocess API; everything else takes
 * an `ExecFn` value so it can be swapped out in tests.
 */
export const nodeExec: ExecFn = (command, args, options = {}) =>
  new Promise((resolve) => {
    execFile(
      command,
      args,
      {
        cwd: options.cwd,
        timeout: options.timeoutMs ?? DEFAULT_TIMEOUT_MS,
        windowsHide: true,
        env: options.env ?? process.env,
        maxBuffer: DEFAULT_MAX_BUFFER,
      },
      (error, stdout, stderr) => {
        if (!error) {
          resolve({ stdout, stderr, code: 0 });
          return;
        }
        const errno = error as NodeJS.ErrnoException;
        // `code` is a numeric exit code on a process that ran and exited
        // non-zero, or a string errno (e.g. "ENOENT") when the executable
        // could not be spawned at all.
        const code = typeof errno.code === "number" ? errno.code : null;
        resolve({ stdout, stderr, code });
      },
    );
  });

/** True when an `ExecResult` represents "the tool could not be spawned". */
export function isSpawnFailure(result: ExecResult): boolean {
  return result.code === null;
}

/** True when an `ExecResult` represents a clean (exit-0) success. */
export function isExecSuccess(result: ExecResult): boolean {
  return result.code === 0;
}
