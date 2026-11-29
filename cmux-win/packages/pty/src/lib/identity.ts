/**
 * Spawn environment identity.
 *
 * Every PTY gets the caller's inherited environment, then the spec's overrides,
 * then the cmux-win identity vars. Both CWINMUX_SURFACE_ID and CMUX_SURFACE_ID
 * are set on every spawn: CWINMUX_* is native, and CMUX_* keeps drop-in cmux
 * agents (which look for CMUX_SURFACE_ID) working unchanged.
 */

import type { SurfaceId } from "../session-host.js";

/**
 * Merge `specEnv` over `baseEnv` and stamp the identity vars.
 *
 * `baseEnv` is normally a cleaned `process.env` (undefined values removed).
 * `specEnv` are the caller's per-spawn overrides. The identity vars are applied
 * last so a spec can never accidentally shadow them.
 */
export function buildSpawnEnv(
  baseEnv: Record<string, string>,
  specEnv: Record<string, string> | undefined,
  surfaceId: SurfaceId,
): Record<string, string> {
  const terminalEnv = { ...baseEnv };
  // Automation flags must not turn a real interactive terminal monochrome or into Node mode.
  delete terminalEnv.NO_COLOR;
  delete terminalEnv.ELECTRON_RUN_AS_NODE;
  return {
    ...terminalEnv,
    ...(specEnv ?? {}),
    TERM: "xterm-256color",
    COLORTERM: "truecolor",
    CWINMUX: "1",
    CWINMUX_SURFACE_ID: surfaceId,
    CMUX_SURFACE_ID: surfaceId,
  };
}

/** Cleaned copy of process.env with undefined values dropped (for spawning). */
export function cleanProcessEnv(env: NodeJS.ProcessEnv = process.env): Record<string, string> {
  return Object.fromEntries(
    Object.entries(env).filter((e): e is [string, string] => e[1] !== undefined),
  );
}
