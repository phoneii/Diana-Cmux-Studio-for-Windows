/**
 * Legacy config helpers, now backed by the M7 config system (@cmux-win/config)
 * and the ConfigService path resolution. Kept because the SessionManager reads
 * `session.restoreOnLaunch` at boot, before the ConfigService is constructed.
 *
 * The full owner (watch + live reload + JSONC editor + settings UI) is
 * `main/config/config-service.ts`; this module is the boot-time read slice.
 */
import { existsSync, readFileSync } from "node:fs";
import { parseJsonc, resolveConfig } from "@cmux-win/config";
import { resolveConfigPath } from "./config/config-service";

export interface SessionConfig {
  restoreOnLaunch: boolean;
}

/** Absolute path to the cmux config file for this platform. */
export function configPath(): string {
  return resolveConfigPath();
}

/**
 * Resolve the session-restore policy. Order:
 *   1. `CWINMUX_NO_RESTORE=1` / `CMUX_NO_RESTORE=1` env escape hatch → disabled.
 *   2. `session.restoreOnLaunch` in cmux.json (JSONC) → honored if present.
 *   3. Default: restore enabled (cmux restores by default).
 */
export function readSessionConfig(): SessionConfig {
  if (process.env.CWINMUX_NO_RESTORE === "1" || process.env.CMUX_NO_RESTORE === "1") {
    return { restoreOnLaunch: false };
  }
  try {
    const path = configPath();
    if (existsSync(path)) {
      const resolved = resolveConfig(parseJsonc(readFileSync(path, "utf8")));
      return { restoreOnLaunch: resolved.session.restoreOnLaunch };
    }
  } catch {
    /* no config / unreadable / malformed → default */
  }
  return { restoreOnLaunch: true };
}
