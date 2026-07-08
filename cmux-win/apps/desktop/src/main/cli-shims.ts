/**
 * CLI availability inside app terminals.
 *
 * The bundled `cmux-win` CLI (packages/cli dist/cmux-win.cjs, a single CJS
 * bundle) ships with the app — packaged builds carry it in
 * `process.resourcesPath/cli/cmux-win.cjs` (electron-builder extraResources),
 * dev runs resolve it from the workspace. There is no system Node on user
 * machines, so the shims exec the app's own Electron binary as Node
 * (ELECTRON_RUN_AS_NODE=1 + process.execPath).
 *
 * At every startup a shims dir is (re)generated at `userData/cli-bin`
 * containing BOTH command names (the primary name and the legacy `cwinmux`
 * alias), each as a POSIX + cmd pair, all exec'ing the same CJS bundle:
 *   - `cmux-win` / `cmux-win.cmd`   primary program name
 *   - `cwinmux`  / `cwinmux.cmd`    legacy alias (kept working)
 * with the absolute runtime + CLI paths embedded (regenerating on startup
 * keeps them correct across app moves/updates). Spawned shells get this dir
 * PATH-prepended (see ipc.ts).
 */
import { app } from "electron";
import { chmodSync, existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export interface CliShims {
  /** Directory to PATH-prepend in spawned terminals (null = CLI missing). */
  readonly shimsDir: string | null;
  /** Resolved path of the bundled CLI bundle (null = not found). */
  readonly cliPath: string | null;
}

/** Locates the bundled CLI: packaged resources first, then the dev workspace. */
export function resolveBundledCliPath(): string | null {
  const candidates = [
    // Packaged: extraResources → <resources>/cli/cmux-win.cjs
    join(process.resourcesPath ?? "", "cli", "cmux-win.cjs"),
    // Dev: monorepo workspace relative to apps/desktop (app path = package dir)
    join(app.getAppPath(), "../../packages/cli/dist/cmux-win.cjs"),
  ];
  for (const candidate of candidates) {
    try {
      if (candidate && existsSync(candidate)) return candidate;
    } catch {
      /* keep looking */
    }
  }
  return null;
}

/** Both command names ship: the primary program name + the legacy alias. */
const CLI_SHIM_NAMES = ["cmux-win", "cwinmux"] as const;

/** Writes/refreshes the shim scripts. Failures degrade to "no CLI in PATH". */
export function ensureCliShims(): CliShims {
  const cliPath = resolveBundledCliPath();
  if (cliPath === null) {
    console.warn("[cmux-win] bundled CLI not found; terminals get no `cmux-win` shim");
    return { shimsDir: null, cliPath: null };
  }

  const shimsDir = join(app.getPath("userData"), "cli-bin");
  try {
    mkdirSync(shimsDir, { recursive: true });

    // Generate a POSIX + cmd pair for every command name. All names exec the
    // same CJS bundle, so `cmux-win` and its legacy `cwinmux` alias behave
    // identically. ELECTRON_RUN_AS_NODE makes the app binary behave as Node.
    for (const name of CLI_SHIM_NAMES) {
      // POSIX shim (Linux dev loop now, WSL later).
      const shShim = `#!/bin/sh
# ${name} CLI shim (generated at app startup; do not edit)
ELECTRON_RUN_AS_NODE=1 exec "${process.execPath}" "${cliPath}" "$@"
`;
      const shPath = join(shimsDir, name);
      writeFileSync(shPath, shShim, "utf8");
      chmodSync(shPath, 0o755);

      // Windows cmd shim (CRLF). cmd resolves `<name>` → <name>.cmd via PATHEXT.
      const cmdShim =
        `@echo off\r\n` +
        `rem ${name} CLI shim (generated at app startup; do not edit)\r\n` +
        `set ELECTRON_RUN_AS_NODE=1\r\n` +
        `"${process.execPath}" "${cliPath}" %*\r\n`;
      writeFileSync(join(shimsDir, `${name}.cmd`), cmdShim, "utf8");
    }

    console.log(`[cmux-win] CLI shims ready at ${shimsDir} -> ${cliPath}`);
    return { shimsDir, cliPath };
  } catch (error) {
    console.warn("[cmux-win] failed to write CLI shims:", error);
    return { shimsDir: null, cliPath };
  }
}
