/**
 * Shell-integration wiring for the main process.
 *
 * At app startup, materialize the @cmux-win/shell-integration OSC 133 scripts
 * once into app.getPath("userData")/shell-integration (versioned + idempotent:
 * materializeScripts skips disk writes when the on-disk .version matches).
 * At spawn time, apply the per-shell-kind injection (extra args + env) to the
 * SpawnSpec so the spawned shell emits FinalTerm prompt/command marks in-band.
 *
 * Opt-out: CWINMUX_SHELL_INTEGRATION=0 (or the cmux-compatible
 * CMUX_SHELL_INTEGRATION=0) in the app's environment skips injection entirely
 * — shells launch with their clean default argv.
 */
import { app } from "electron";
import {
  buildSpawnInjection,
  getShellIntegrationDir,
  materializeScripts,
  type ShellIntegrationPaths,
} from "@cmux-win/shell-integration";

let paths: ShellIntegrationPaths | null = null;
let initFailed = false;

/** Whether the user opted out via env (native or cmux-compatible name). */
export function shellIntegrationDisabled(): boolean {
  return (
    process.env.CWINMUX_SHELL_INTEGRATION === "0" ||
    process.env.CMUX_SHELL_INTEGRATION === "0"
  );
}

/**
 * Materialize the integration scripts (once). Safe to call repeatedly; a
 * write failure is logged once and disables injection for the session (a
 * missing semantic marker beats a broken spawn).
 */
export function initShellIntegration(): ShellIntegrationPaths | null {
  if (paths || initFailed) return paths;
  if (shellIntegrationDisabled()) {
    console.log("[cmux-win] shell integration disabled via env (CWINMUX_SHELL_INTEGRATION=0)");
    initFailed = true;
    return null;
  }
  try {
    paths = materializeScripts(getShellIntegrationDir(app.getPath("userData")));
    console.log(`[cmux-win] shell integration scripts at ${paths.bash}`);
  } catch (err) {
    console.warn("[cmux-win] failed to materialize shell-integration scripts:", err);
    initFailed = true;
  }
  return paths;
}

export interface IntegrationResult {
  extraArgs: string[];
  extraEnv: Record<string, string>;
}

/**
 * Build the spawn injection for a resolved shell executable. Returns null for
 * unknown shells (cmd.exe, fish), when opted out, or when materialization
 * failed — callers spawn the shell with its default argv in that case.
 */
export function integrationFor(shellFile: string): IntegrationResult | null {
  const p = initShellIntegration();
  if (!p) return null;
  const injection = buildSpawnInjection(shellFile, p);
  if (!injection) return null;

  const extraEnv: Record<string, string> = { ...injection.env };
  // zsh: the stubs source the user's real config from CWINMUX_USER_ZDOTDIR /
  // CMUX_USER_ZDOTDIR — export the ORIGINAL ZDOTDIR (or leave unset → $HOME).
  if ("ZDOTDIR" in injection.env) {
    const userZdotdir = process.env.ZDOTDIR;
    if (userZdotdir) {
      extraEnv.CWINMUX_USER_ZDOTDIR = userZdotdir;
      extraEnv.CMUX_USER_ZDOTDIR = userZdotdir;
    }
  }
  return { extraArgs: injection.args, extraEnv };
}
