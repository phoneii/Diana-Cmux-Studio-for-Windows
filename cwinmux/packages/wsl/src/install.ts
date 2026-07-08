/**
 * In-WSL CLI install command builders.
 *
 * Produces the exact `wsl.exe -d <distro> -- sh -c '<script>'` invocation (and
 * the human-readable step list behind it) that copies the Linux `cwinmux` CLI
 * bundle from the Windows resources dir (visible in WSL via `/mnt/c`) into
 * `~/.cwinmux/bin`, makes it executable, idempotently prepends it to PATH in
 * the user's shell rc files, and verifies the result.
 *
 * Pure + deterministic: given the same inputs the same script/argv come out, so
 * tests can assert them byte-for-byte and `install-cli --dry-run` can print the
 * plan without touching a distro.
 */
import { buildWslExec } from "./spawn.js";

/** Marker comment guarding the idempotent PATH snippet in rc files. */
export const CLI_PATH_MARKER = "# cwinmux-cli (managed)";

export interface InstallCliOptions {
  distro: string;
  /**
   * POSIX path (inside WSL, i.e. under `/mnt/c/...`) of the Linux CLI bundle to
   * copy. The app translates its Windows resources path via {@link winToWsl}.
   */
  sourcePosixPath: string;
  /** Install dir inside the distro. Defaults to `$HOME/.cwinmux/bin`. */
  binDir?: string;
}

export interface InstallStep {
  readonly description: string;
  readonly shell: string;
}

const DEFAULT_BIN_DIR = "$HOME/.cwinmux/bin";

/** Single-quote a POSIX shell string literal (escapes embedded single quotes). */
function sq(s: string): string {
  return `'${s.replace(/'/g, `'\\''`)}'`;
}

/** The ordered install steps (each a POSIX `sh` snippet), for display + audit. */
export function buildInstallSteps(opts: InstallCliOptions): InstallStep[] {
  const binDir = opts.binDir ?? DEFAULT_BIN_DIR;
  const src = sq(opts.sourcePosixPath);
  const target = `"${binDir}/cwinmux"`;
  const snippet = `export PATH="${binDir}:$PATH" ${CLI_PATH_MARKER}`;
  // rc files: .profile is always ensured; .bashrc/.zshrc only when they exist.
  const rcLoop =
    `for rc in "$HOME/.profile" "$HOME/.bashrc" "$HOME/.zshrc"; do ` +
    `if [ "$rc" = "$HOME/.profile" ] || [ -f "$rc" ]; then ` +
    `grep -qF ${sq(CLI_PATH_MARKER)} "$rc" 2>/dev/null || printf '%s\\n' ${sq(snippet)} >> "$rc"; ` +
    `fi; done`;

  return [
    { description: "create the bin directory", shell: `mkdir -p "${binDir}"` },
    { description: "copy the Linux CLI bundle from /mnt/c", shell: `cp ${src} ${target}` },
    { description: "make the CLI executable", shell: `chmod +x ${target}` },
    { description: "prepend the CLI to PATH in shell rc files (idempotent)", shell: rcLoop },
    { description: "verify the installed CLI", shell: `${target} --version` },
  ];
}

/** The combined POSIX script (steps joined, aborting on the first failure). */
export function buildInstallScript(opts: InstallCliOptions): string {
  const body = buildInstallSteps(opts)
    .map((s) => s.shell)
    .join("\n");
  return `set -e\n${body}\n`;
}

/**
 * The full `wsl.exe` invocation that runs the install script in `opts.distro`.
 */
export function buildInstallCliCommand(opts: InstallCliOptions): { file: string; args: string[] } {
  return buildWslExec(opts.distro, buildInstallScript(opts));
}
