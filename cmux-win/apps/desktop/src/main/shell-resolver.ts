/**
 * Shell resolver — maps a renderer shell request to a concrete, launchable
 * argv, delegating the hard parts to @cmux-win/pty's shell-resolution:
 *
 *   - win32: Store-alias-safe pwsh 7 discovery (readlink the App-Execution
 *     alias so node-pty spawns pwsh 7, not a silent downgrade to 5.1),
 *     Windows PowerShell 5.1, cmd.exe, and Git-Bash-only bash.exe (never
 *     System32\bash.exe, which is WSL's launcher).
 *   - linux/dev-loop: $SHELL (well-known locations, else the raw value).
 *
 * `"auto"` resolves to the platform default (win32: getWindowsDefaultShell —
 * pwsh 7 → 5.1 → cmd; linux: posix $SHELL). The returned `kind` is a concrete
 * ShellKind used for the SpawnSpec (snapshot bookkeeping + WSL handling); the
 * shell-integration layer classifies the resolved `file` separately.
 */
import {
  buildDefaultArgs,
  getWindowsDefaultShell,
  resolveBareShellName,
} from "@cmux-win/pty";
import type { ShellKind } from "@cmux-win/pty";
import type { ShellRequest } from "../shared/ipc";

export interface ResolvedCommand {
  file: string;
  args: string[];
  /** Concrete ShellKind for the SpawnSpec (never "auto"). */
  kind: ShellKind;
}

/** Bare executable name node-pty / CreateProcess should resolve for a kind. */
const WIN32_BARE: Record<Exclude<ShellKind, "posix">, string> = {
  pwsh: "pwsh.exe",
  powershell: "powershell.exe",
  cmd: "cmd.exe",
  "git-bash": "bash.exe",
  wsl: "wsl.exe",
};

/** Map a resolved default-shell path back to a ShellKind for bookkeeping. */
function kindFromWin32Path(p: string): ShellKind {
  const leaf = (p.split(/[\\/]/).pop() ?? p).toLowerCase();
  if (leaf === "pwsh.exe") return "pwsh";
  if (leaf === "powershell.exe") return "powershell";
  if (leaf === "bash.exe") return "git-bash";
  if (leaf === "wsl.exe") return "wsl";
  return "cmd";
}

export function resolveCommand(
  shell: ShellRequest,
  opts: { distro?: string; posixCwd?: string } = {},
): ResolvedCommand {
  if (process.platform !== "win32") {
    // Linux / dev loop: launch $SHELL (well-known path, else the raw value).
    const raw = process.env.SHELL ?? "bash";
    const file = resolveBareShellName(raw) ?? process.env.SHELL ?? "/bin/bash";
    return { file, args: buildDefaultArgs("posix"), kind: "posix" };
  }

  // win32
  if (shell === "auto") {
    const file = getWindowsDefaultShell();
    const kind = kindFromWin32Path(file);
    const argKind: ShellKind = kind === "posix" ? "cmd" : kind;
    return { file, args: buildDefaultArgs(argKind, opts), kind };
  }

  const kind: ShellKind = shell === "posix" ? "cmd" : shell; // posix on win32 is nonsensical
  const bare = WIN32_BARE[kind as Exclude<ShellKind, "posix">] ?? "cmd.exe";
  const file = resolveBareShellName(bare) ?? bare;
  return { file, args: buildDefaultArgs(kind, opts), kind };
}
