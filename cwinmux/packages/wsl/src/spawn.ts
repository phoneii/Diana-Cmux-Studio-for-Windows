/**
 * `wsl.exe` command builders (pure — no spawn, no fs).
 *
 * Two shapes:
 *   - {@link buildWslSpawn} builds the argv for an interactive/one-shot distro
 *     launch: `-d <distro> --cd <posixCwd> [-- <command…>]`.
 *   - {@link buildWslExec} builds a scripted one-shot: `-d <distro> -- sh -c
 *     '<script>'` (used by the in-WSL CLI installer).
 *
 * `--cd` takes a POSIX path (a restored WSL cwd is not a valid Win32 process
 * cwd), and the `-- <argv…>` exec form bypasses the login shell so the command
 * runs verbatim.
 */

export interface WslSpawnOptions {
  /** Target distro (omitted ⇒ the default distro). */
  distro?: string;
  /** POSIX working directory inside the distro (`--cd`). */
  posixCwd?: string;
  /** Exec-form command argv appended after `--`. Omit for an interactive shell. */
  command?: readonly string[];
}

/** Build `wsl.exe` argv for launching a distro (see module doc). */
export function buildWslSpawn(opts: WslSpawnOptions = {}): { file: string; args: string[] } {
  const args: string[] = [];
  if (opts.distro !== undefined && opts.distro.length > 0) {
    args.push("-d", opts.distro);
  }
  if (opts.posixCwd !== undefined && opts.posixCwd.length > 0) {
    args.push("--cd", opts.posixCwd);
  }
  if (opts.command !== undefined && opts.command.length > 0) {
    args.push("--", ...opts.command);
  }
  return { file: "wsl.exe", args };
}

/**
 * Build a scripted one-shot: `wsl.exe -d <distro> -- sh -c '<script>'`. The
 * script is passed as a single argv element (no shell-escaping is applied — the
 * caller owns the script contents), which is how CreateProcess-based spawners
 * (node-pty) want it.
 */
export function buildWslExec(distro: string, script: string): { file: string; args: string[] } {
  const args: string[] = [];
  if (distro.length > 0) args.push("-d", distro);
  args.push("--", "sh", "-c", script);
  return { file: "wsl.exe", args };
}
