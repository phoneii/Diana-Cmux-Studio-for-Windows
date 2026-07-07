/**
 * Per-shell launch-argument builders.
 *
 * Portions adapted from wmux (https://github.com/amirlehmam/wmux), MIT License,
 * Copyright (c) amirlehmam. See THIRD_PARTY_NOTICES.md.
 *
 * Pure functions only — no filesystem or node-pty access — so every argv shape
 * is unit-testable on any platform. Shell-integration script injection is left
 * to a later milestone (M1); v1 M0 launches clean interactive shells.
 */

import type { ShellKind } from "../session-host.js";

/**
 * A POSIX/WSL path (e.g. /home/user/project restored from a session snapshot).
 * Such a path is NOT a valid working dir for a Win32 process and makes
 * `pty.spawn` fail with error 267 (ERROR_DIRECTORY). Win32 paths are
 * drive-rooted (`C:\...`) or UNC (`\\server\...`); a single leading forward
 * slash means POSIX.
 */
export function isPosixPath(p: string): boolean {
  return p.startsWith("/") && !p.startsWith("//");
}

/** PowerShell 7+ (pwsh) — clean interactive shell. */
export function buildPwshArgs(): string[] {
  return ["-NoLogo"];
}

/** Windows PowerShell 5.1 — same clean interactive invocation. */
export function buildPowershellArgs(): string[] {
  return ["-NoLogo"];
}

/** cmd.exe — interactive (`/K` keeps it open). */
export function buildCmdArgs(): string[] {
  return ["/K"];
}

/** Git Bash — interactive login shell. */
export function buildGitBashArgs(): string[] {
  return ["-i", "-l"];
}

/**
 * WSL launch args (issue #60 recipe): select the distro and open the working
 * dir INSIDE the distro. `--cd` takes a POSIX path; a restored POSIX cwd can't
 * be a Win32 process cwd (error 267), so it is routed here instead.
 *
 * Builds `["-d", distro, "--cd", posixCwd]` when both are provided; each half is
 * emitted only when its value is present.
 */
export function buildWslArgs(distro?: string, posixCwd?: string): string[] {
  const args: string[] = [];
  if (distro) args.push("-d", distro);
  if (posixCwd) args.push("--cd", posixCwd);
  return args;
}

/** POSIX dev-loop shell ($SHELL) — args come from the caller (usually none). */
export function buildPosixArgs(): string[] {
  return [];
}

/**
 * Default interactive argv for a shell kind. WSL needs its distro/cwd, so it is
 * handled by {@link buildWslArgs} at the call site; passing them here is a
 * convenience for the common path.
 */
export function buildDefaultArgs(kind: ShellKind, opts: { distro?: string; posixCwd?: string } = {}): string[] {
  switch (kind) {
    case "pwsh":
      return buildPwshArgs();
    case "powershell":
      return buildPowershellArgs();
    case "cmd":
      return buildCmdArgs();
    case "git-bash":
      return buildGitBashArgs();
    case "wsl":
      return buildWslArgs(opts.distro, opts.posixCwd);
    case "posix":
      return buildPosixArgs();
    default: {
      // Exhaustiveness guard: a new ShellKind must add a branch above.
      const _never: never = kind;
      return _never;
    }
  }
}
