/**
 * Trivial shell resolver for M0: map a ShellKind to a concrete argv.
 *
 * This is deliberately minimal — the full resolver (MS-Store pwsh alias fix,
 * WSL distro launch, Git Bash discovery, Store-alias handling) lands in M1 from
 * the terminal-parity workstream. Keep the signature stable so that work is a
 * drop-in replacement.
 */
import { accessSync, constants } from "node:fs";
import { delimiter, join } from "node:path";
import type { ShellKind } from "../../../../packages/pty/src/session-host";

export interface ResolvedCommand {
  file: string;
  args: string[];
}

/** First of `names` found on PATH, or undefined. */
function firstOnPath(names: string[]): string | undefined {
  const dirs = (process.env.PATH ?? "").split(delimiter).filter(Boolean);
  for (const name of names) {
    for (const dir of dirs) {
      const full = join(dir, name);
      try {
        accessSync(full, constants.X_OK);
        return full;
      } catch {
        // not here; keep looking
      }
    }
  }
  return undefined;
}

export function resolveCommand(shell: ShellKind): ResolvedCommand {
  if (process.platform === "win32") {
    switch (shell) {
      case "pwsh":
        // pwsh.exe (PS 7+) preferred, then Windows PowerShell 5.1, then cmd.
        return { file: firstOnPath(["pwsh.exe", "powershell.exe", "cmd.exe"]) ?? "cmd.exe", args: [] };
      case "powershell":
        return { file: firstOnPath(["powershell.exe"]) ?? "powershell.exe", args: [] };
      case "cmd":
        return { file: firstOnPath(["cmd.exe"]) ?? "cmd.exe", args: [] };
      case "git-bash":
        return { file: firstOnPath(["bash.exe"]) ?? "bash.exe", args: ["-i", "-l"] };
      case "wsl":
        return { file: "wsl.exe", args: [] };
      case "posix":
      default:
        return { file: "cmd.exe", args: [] };
    }
  }

  // Linux / dev loop.
  const shellPath = process.env.SHELL ?? firstOnPath(["bash", "sh"]) ?? "/bin/bash";
  return { file: shellPath, args: [] };
}
