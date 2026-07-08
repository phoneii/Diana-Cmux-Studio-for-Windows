/**
 * Windows shell candidate paths + pwsh-7 launchability resolution.
 *
 * Portions adapted from wmux (https://github.com/openwong2kim/wmux),
 * MIT License, Copyright (c) 2025 openwong2kim. See THIRD_PARTY_NOTICES.md.
 * Ported from src/shared/shellResolution.ts.
 *
 * Single source of truth for resolving a Windows shell name to a path that
 * node-pty can actually spawn. The subtle case this exists to fix: the
 * PowerShell 7 installed via the Microsoft Store lives at
 * %LOCALAPPDATA%\Microsoft\WindowsApps\pwsh.exe as an App Execution Alias — a
 * 0-byte IO_REPARSE_TAG_APPEXECLINK reparse point. `fs.existsSync()` does not
 * follow it (existsSync-only detection misses it entirely) AND node-pty's
 * CreateProcess cannot launch the alias stub directly: it silently downgrades
 * to Windows PowerShell 5.1 (dogfood 2026-06-10: declaring the alias as the
 * shell spawned 5.1, not pwsh 7). The fix is to hand back the *resolved*
 * package target (readlink — the same path libuv would resolve).
 *
 * Kept pure/testable: all filesystem access goes through node:fs and the paths
 * are built with literal backslashes (not path.join) so the exact same strings
 * are produced on POSIX test hosts, where process.platform is mocked.
 */

import fs from "node:fs";
import path from "node:path";

/**
 * Resolve a Windows shell candidate to a path node-pty can actually spawn, or
 * null if it is not launchable.
 *
 * A regular file launches as-is. A Store App-Execution-Alias is a symlink-like
 * reparse point: readlink it to the real package target and return that iff the
 * target exists (this also filters out a dead alias stub left by an uninstalled
 * package).
 */
export function resolveLaunchableWindowsExe(p: string): string | null {
  if (!p) return null;
  try {
    if (fs.existsSync(p)) return p;
    if (!fs.lstatSync(p).isSymbolicLink()) return null;
    const target = fs.readlinkSync(p);
    // win32 semantics explicitly: this helper only runs for Windows paths, but
    // unit tests exercise it on POSIX hosts too.
    const resolved = path.win32.isAbsolute(target)
      ? target
      : path.resolve(path.dirname(p), target);
    return fs.existsSync(resolved) ? resolved : null;
  } catch {
    return null;
  }
}

/**
 * PowerShell 7 candidate locations on Windows, in preference order: traditional
 * installer first, then the Microsoft Store App Execution Alias. Built with
 * literal backslashes so the exact same strings are produced on POSIX test
 * hosts.
 */
export function windowsPwsh7Candidates(): string[] {
  return [
    `${process.env.ProgramFiles || "C:\\Program Files"}\\PowerShell\\7\\pwsh.exe`,
    `${process.env.LOCALAPPDATA || ""}\\Microsoft\\WindowsApps\\pwsh.exe`,
  ];
}

/**
 * Find a launchable PowerShell 7 on Windows, resolving the Store alias to its
 * real package target. Returns null when no usable pwsh 7 is present.
 */
export function findWindowsPwsh7(): string | null {
  for (const p of windowsPwsh7Candidates()) {
    const launchable = resolveLaunchableWindowsExe(p);
    if (launchable) return launchable;
  }
  return null;
}

/** Windows PowerShell 5.1 — present on every Windows box. */
export function windowsPowerShell51Path(): string {
  return `${process.env.SystemRoot || "C:\\Windows"}\\System32\\WindowsPowerShell\\v1.0\\powershell.exe`;
}

/**
 * Git Bash candidate locations on Windows, in preference order.
 *
 * Deliberately does NOT include `%SystemRoot%\System32\bash.exe`: that binary
 * is the WSL launcher (`bash.exe` → default WSL distro), not Git Bash. Spawning
 * it as "Git Bash" would silently drop the user into WSL. Git Bash ships under
 * Program Files\Git. (The reference kept System32\bash.exe in its combined
 * candidate list; cmux-win separates WSL from Git Bash, so it is excluded here —
 * see ATTRIBUTION.md deviation note.)
 */
export function windowsGitBashCandidates(): string[] {
  const progFiles = process.env.ProgramFiles || "C:\\Program Files";
  const progFilesX86 = process.env["ProgramFiles(x86)"] || "C:\\Program Files (x86)";
  return [
    `${progFiles}\\Git\\bin\\bash.exe`,
    `${progFiles}\\Git\\usr\\bin\\bash.exe`,
    `${progFilesX86}\\Git\\bin\\bash.exe`,
  ];
}

/**
 * Candidate absolute paths for a bare shell executable name (e.g. "pwsh.exe",
 * "zsh"), per platform, in preference order. Platform is checked at call time
 * (not import time) so tests that redefine process.platform resolve against the
 * right table.
 */
export function bareShellCandidates(basename: string): string[] {
  if (process.platform === "win32") {
    const systemRoot = process.env.SystemRoot || "C:\\Windows";
    switch (basename) {
      case "powershell.exe":
        return [windowsPowerShell51Path()];
      case "pwsh.exe":
        return windowsPwsh7Candidates();
      case "cmd.exe":
        return [`${systemRoot}\\System32\\cmd.exe`];
      // Git Bash only — System32\bash.exe is WSL's launcher, excluded on purpose.
      case "bash.exe":
        return windowsGitBashCandidates();
      case "wsl.exe":
        return [`${systemRoot}\\System32\\wsl.exe`];
      default:
        return [];
    }
  }
  if (process.platform === "darwin") {
    switch (basename) {
      case "zsh":
        return ["/bin/zsh"];
      case "bash":
        return ["/bin/bash"];
      case "pwsh":
        return ["/opt/homebrew/bin/pwsh", "/usr/local/bin/pwsh"];
      case "fish":
        return ["/opt/homebrew/bin/fish", "/usr/local/bin/fish"];
      default:
        return [];
    }
  }
  if (process.platform === "linux") {
    switch (basename) {
      case "bash":
        return ["/bin/bash"];
      case "zsh":
        return ["/usr/bin/zsh", "/bin/zsh"];
      case "pwsh":
        return ["/usr/bin/pwsh", "/snap/bin/pwsh"];
      case "fish":
        return ["/usr/bin/fish"];
      default:
        return [];
    }
  }
  return [];
}

/**
 * Resolve a bare shell name to a launchable absolute path, or null when no
 * well-known location matches (callers may then fall back to PATH search). On
 * Windows each candidate goes through the Store-alias readlink resolution, so a
 * bare "pwsh.exe" resolves on Store-only boxes too.
 */
export function resolveBareShellName(cmd: string): string | null {
  const basename = path.basename(cmd).toLowerCase();
  for (const c of bareShellCandidates(basename)) {
    if (process.platform === "win32") {
      const launchable = resolveLaunchableWindowsExe(c);
      if (launchable) return launchable;
    } else {
      try {
        if (fs.existsSync(c)) return c;
      } catch {
        /* skip */
      }
    }
  }
  return null;
}

/**
 * Whether `wsl.exe` is present on this Windows box (WSL feature installed).
 * Returns false off Windows.
 */
export function isWslAvailable(): boolean {
  if (process.platform !== "win32") return false;
  return resolveBareShellName("wsl.exe") !== null;
}

/**
 * Default shell resolution for Windows: PowerShell 7 (either install flavor) →
 * Windows PowerShell 5.1 → bare names as a last resort (let CreateProcess
 * search PATH). 5.1 ships on every Windows box, so a 5.1-first order would mask
 * an installed pwsh 7 forever — never resolve 5.1 first.
 */
export function getWindowsDefaultShell(): string {
  const pwsh7 = findWindowsPwsh7();
  if (pwsh7) return pwsh7;
  const candidates = [windowsPowerShell51Path(), "powershell.exe", "cmd.exe"];
  for (const shell of candidates) {
    try {
      if (fs.existsSync(shell)) return shell;
    } catch {
      /* skip */
    }
  }
  return "cmd.exe";
}
