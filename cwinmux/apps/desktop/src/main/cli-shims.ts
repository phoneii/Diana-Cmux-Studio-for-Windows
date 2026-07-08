/**
 * CLI availability inside app terminals.
 *
 * The bundled `cwinmux` CLI (packages/cli dist/cwinmux.cjs, a single CJS
 * bundle) ships with the app — packaged builds carry it in
 * `process.resourcesPath/cli/cwinmux.cjs` (electron-builder extraResources),
 * dev runs resolve it from the workspace. There is no system Node on user
 * machines, so the shims exec the app's own Electron binary as Node
 * (ELECTRON_RUN_AS_NODE=1 + process.execPath).
 *
 * At every startup a shims dir is (re)generated at `userData/cli-bin`
 * containing:
 *   - `cwinmux`      POSIX sh shim (Linux dev loop now, WSL later)
 *   - `cwinmux.cmd`  Windows cmd shim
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
    // Packaged: extraResources → <resources>/cli/cwinmux.cjs
    join(process.resourcesPath ?? "", "cli", "cwinmux.cjs"),
    // Dev: monorepo workspace relative to apps/desktop (app path = package dir)
    join(app.getAppPath(), "../../packages/cli/dist/cwinmux.cjs"),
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

/** Writes/refreshes the shim scripts. Failures degrade to "no CLI in PATH". */
export function ensureCliShims(): CliShims {
  const cliPath = resolveBundledCliPath();
  if (cliPath === null) {
    console.warn("[cwinmux] bundled CLI not found; terminals get no `cwinmux` shim");
    return { shimsDir: null, cliPath: null };
  }

  const shimsDir = join(app.getPath("userData"), "cli-bin");
  try {
    mkdirSync(shimsDir, { recursive: true });

    // POSIX shim. ELECTRON_RUN_AS_NODE makes the app binary behave as Node.
    // ELECTRON_NO_ATTACH_CONSOLE/ELECTRON_DISABLE_* leakage is harmless here.
    const shShim = `#!/bin/sh
# cwinmux CLI shim (generated at app startup; do not edit)
ELECTRON_RUN_AS_NODE=1 exec "${process.execPath}" "${cliPath}" "$@"
`;
    const shPath = join(shimsDir, "cwinmux");
    writeFileSync(shPath, shShim, "utf8");
    chmodSync(shPath, 0o755);

    // Windows cmd shim (CRLF). cmd resolves `cwinmux` → cwinmux.cmd via PATHEXT.
    const cmdShim =
      `@echo off\r\n` +
      `rem cwinmux CLI shim (generated at app startup; do not edit)\r\n` +
      `set ELECTRON_RUN_AS_NODE=1\r\n` +
      `"${process.execPath}" "${cliPath}" %*\r\n`;
    writeFileSync(join(shimsDir, "cwinmux.cmd"), cmdShim, "utf8");

    console.log(`[cwinmux] CLI shims ready at ${shimsDir} -> ${cliPath}`);
    return { shimsDir, cliPath };
  } catch (error) {
    console.warn("[cwinmux] failed to write CLI shims:", error);
    return { shimsDir: null, cliPath };
  }
}
