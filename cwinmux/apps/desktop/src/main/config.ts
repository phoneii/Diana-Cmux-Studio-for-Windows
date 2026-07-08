/**
 * Minimal, tolerant reader for the cwinmux/cmux config file (M3b needs only
 * `session.restoreOnLaunch`). The full config system with schema + settings UI
 * + live reload is M7; this is a deliberately small forward-compatible slice.
 *
 * Config lives at `%USERPROFILE%\.config\cmux\cmux.json` (Windows) /
 * `~/.config/cmux/cmux.json` (Linux dev loop) and is authored as JSONC (cmux
 * allows comments). We strip comments with a small string-aware state machine
 * and JSON.parse; any read/parse failure falls back to defaults (never throws).
 */
import { homedir } from "node:os";
import { join } from "node:path";
import { readFileSync } from "node:fs";

/** Strip `//` line and block comments from JSONC without touching string bodies. */
export function stripJsonComments(input: string): string {
  let out = "";
  let inString = false;
  let stringQuote = "";
  let inLine = false;
  let inBlock = false;
  for (let i = 0; i < input.length; i += 1) {
    const c = input[i]!;
    const next = input[i + 1];
    if (inLine) {
      if (c === "\n") {
        inLine = false;
        out += c;
      }
      continue;
    }
    if (inBlock) {
      if (c === "*" && next === "/") {
        inBlock = false;
        i += 1;
      }
      continue;
    }
    if (inString) {
      out += c;
      if (c === "\\") {
        // Copy the escaped char verbatim.
        if (next !== undefined) {
          out += next;
          i += 1;
        }
      } else if (c === stringQuote) {
        inString = false;
      }
      continue;
    }
    if (c === '"' || c === "'") {
      inString = true;
      stringQuote = c;
      out += c;
      continue;
    }
    if (c === "/" && next === "/") {
      inLine = true;
      i += 1;
      continue;
    }
    if (c === "/" && next === "*") {
      inBlock = true;
      i += 1;
      continue;
    }
    out += c;
  }
  return out;
}

export interface SessionConfig {
  restoreOnLaunch: boolean;
}

/** Absolute path to the cmux config file for this platform. */
export function configPath(): string {
  const base =
    process.platform === "win32"
      ? process.env.USERPROFILE ?? homedir()
      : homedir();
  return join(base, ".config", "cmux", "cmux.json");
}

/**
 * Resolve the session-restore policy. Order:
 *   1. `CWINMUX_NO_RESTORE=1` env escape hatch → disabled.
 *   2. `session.restoreOnLaunch` in cmux.json (JSONC) → honored if present.
 *   3. Default: restore enabled (cmux restores by default).
 */
export function readSessionConfig(): SessionConfig {
  if (process.env.CWINMUX_NO_RESTORE === "1" || process.env.CMUX_NO_RESTORE === "1") {
    return { restoreOnLaunch: false };
  }
  try {
    const raw = readFileSync(configPath(), "utf8");
    const parsed = JSON.parse(stripJsonComments(raw)) as {
      session?: { restoreOnLaunch?: unknown };
    };
    const v = parsed?.session?.restoreOnLaunch;
    if (v === false) return { restoreOnLaunch: false };
    if (v === true) return { restoreOnLaunch: true };
  } catch {
    /* no config / unreadable / malformed → default */
  }
  return { restoreOnLaunch: true };
}
