/**
 * Path resolution for the session index across the three worlds cmux-win spans:
 * native Windows (`%USERPROFILE%`), POSIX, and in-WSL (`~` inside a distro —
 * the POSIX form). Plus the two-way Windows↔WSL path translation cmux/cwinmux
 * need to match a Windows-side cwd against an in-WSL transcript and vice versa.
 */

import {
  agentById,
  resolveSessionIndexPaths,
  type PlatformCtx,
} from "../catalog.js";

/** Resolves an agent's session-index paths for a world. */
export function indexPathsFor(agentId: string, ctx: PlatformCtx): string[] {
  const entry = agentById(agentId);
  if (!entry) return [];
  return resolveSessionIndexPaths(entry, ctx);
}

/**
 * Windows path → WSL `/mnt/<drive>/…`. `C:\\Users\\a` → `/mnt/c/Users/a`.
 * Returns undefined for a non-drive path.
 */
export function winToWslPath(winPath: string): string | undefined {
  const m = /^([A-Za-z]):[\\/](.*)$/.exec(winPath.trim());
  if (!m) return undefined;
  const drive = m[1]!.toLowerCase();
  const rest = m[2]!.replace(/\\/g, "/");
  return `/mnt/${drive}/${rest}`.replace(/\/+$/, "") || `/mnt/${drive}`;
}

/**
 * WSL path → Windows path. `/mnt/c/Users/a` → `C:\\Users\\a`. A non-`/mnt`
 * POSIX path maps to a `\\wsl$\<distro>\…` UNC path when a distro is given,
 * else undefined (a distro-local path has no drive-letter form).
 */
export function wslToWinPath(posixPath: string, distro?: string): string | undefined {
  const trimmed = posixPath.trim();
  const mnt = /^\/mnt\/([a-z])\/(.*)$/i.exec(trimmed);
  if (mnt) {
    const drive = mnt[1]!.toUpperCase();
    const rest = mnt[2]!.replace(/\//g, "\\");
    return `${drive}:\\${rest}`.replace(/\\+$/, "") || `${drive}:\\`;
  }
  if (distro && trimmed.startsWith("/")) {
    return `\\\\wsl$\\${distro}${trimmed.replace(/\//g, "\\")}`;
  }
  return undefined;
}

/**
 * Claude encodes a session's cwd as a project-dir name by replacing "/" (and
 * "." ) with "-" and prefixing "-": `/home/a/proj` → `-home-a-proj`. Matches
 * cmux `RestorableAgentSessionIndex.encodeClaudeProjectDir`.
 */
export function encodeClaudeProjectDir(cwd: string): string {
  return cwd.replace(/[/.]/g, "-");
}

/**
 * Best-effort inverse of the Claude project-dir encoding. Lossy: a real path
 * segment containing "-" collapses into multiple segments, so cmux only trusts
 * this when the candidate exists on disk. `existsSync` lets the caller apply
 * that same guard; without it the raw candidate is returned.
 */
export function decodeClaudeProjectDir(
  dirName: string,
  existsSync?: (p: string) => boolean,
): string | undefined {
  if (!dirName) return undefined;
  const stripped = dirName.startsWith("-") ? dirName.slice(1) : dirName;
  const candidate = "/" + stripped.replace(/-/g, "/");
  if (existsSync && !existsSync(candidate)) return undefined;
  return candidate;
}
