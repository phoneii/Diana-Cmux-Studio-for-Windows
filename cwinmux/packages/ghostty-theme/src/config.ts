/**
 * Ghostty `config` file parser + theme-directive resolution.
 *
 * Recognizes the appearance-relevant subset of Ghostty config directives cmux
 * itself honors (`theme`, `font-family`, `font-size`, `background`,
 * `foreground`, `cursor-color`, `cursor-text`, `selection-background`,
 * `selection-foreground`, `background-opacity`, and `palette = N=#hex`). Unknown
 * keys are tolerated and preserved verbatim in `config.raw`.
 *
 * The `theme` directive may carry cmux/Ghostty's conditional split syntax:
 *   theme = light:Apple System Colors Light,dark:Apple System Colors
 * `resolveThemeName` mirrors upstream cmux
 * `GhosttyConfig.resolveThemeName` (Swift): comma-separated tokens, each either
 * `key:value` (key ∈ light/dark) or a bare fallback used when a side is absent.
 */

import { normalizeHex } from "./color.js";
import { parsePaletteEntry } from "./theme.js";
import type { GhosttyConfig } from "./types.js";

/**
 * Resolve a raw `theme` directive value to a concrete theme name for the given
 * color scheme. Falls back across sides when only one is specified, and to any
 * bare (unscoped) token otherwise. Returns undefined when nothing resolves.
 */
export function resolveThemeName(
  rawThemeValue: string,
  systemDark: boolean,
): string | undefined {
  let fallback: string | undefined;
  let light: string | undefined;
  let dark: string | undefined;

  for (const token of rawThemeValue.split(",")) {
    const entry = token.trim();
    if (entry === "") {
      continue;
    }
    const colon = entry.indexOf(":");
    if (colon === -1) {
      fallback ??= entry;
      continue;
    }
    const key = entry.slice(0, colon).trim().toLowerCase();
    const value = entry.slice(colon + 1).trim();
    if (value === "") {
      continue;
    }
    if (key === "light") {
      light = value;
    } else if (key === "dark") {
      dark = value;
    } else {
      // A colon that is not a light:/dark: qualifier (e.g. a Windows path) is
      // treated as a whole-value fallback, matching Swift's non-2-part branch.
      fallback ??= entry;
    }
  }

  const preferred = systemDark ? dark : light;
  const other = systemDark ? light : dark;
  return preferred ?? fallback ?? other;
}

/** Split a raw theme directive into its light/dark sides (either may be undefined). */
export function splitThemeDirective(rawThemeValue: string): {
  light?: string;
  dark?: string;
} {
  const light = resolveThemeName(rawThemeValue, false);
  const dark = resolveThemeName(rawThemeValue, true);
  const result: { light?: string; dark?: string } = {};
  if (light !== undefined) {
    result.light = light;
  }
  if (dark !== undefined) {
    result.dark = dark;
  }
  return result;
}

/** Parse a Ghostty config file body into a typed, tolerant `GhosttyConfig`. */
export function parseGhosttyConfig(text: string): GhosttyConfig {
  const config: GhosttyConfig = { palette: {}, raw: {} };

  for (const rawLine of text.split(/\r?\n/)) {
    let line = rawLine.trim();
    if (line.startsWith("﻿")) {
      line = line.slice(1).trim();
    }
    if (line === "" || line.startsWith("#")) {
      continue;
    }
    const eq = line.indexOf("=");
    if (eq === -1) {
      continue;
    }
    const key = line.slice(0, eq).trim();
    let value = line.slice(eq + 1).trim();
    if (value.length >= 2 && value.startsWith('"') && value.endsWith('"')) {
      value = value.slice(1, -1);
    }

    // `palette` is multi-valued; everything else is last-wins in `raw`.
    if (key === "palette") {
      const entry = parsePaletteEntry(value);
      if (entry) {
        config.palette[entry[0]] = entry[1];
      }
      // Keep the most recent palette line visible in raw for debugging.
      config.raw[key] = value;
      continue;
    }

    config.raw[key] = value;

    switch (key) {
      case "theme": {
        config.theme = value;
        const split = splitThemeDirective(value);
        if (split.light !== undefined) {
          config.themeLight = split.light;
        }
        if (split.dark !== undefined) {
          config.themeDark = split.dark;
        }
        break;
      }
      case "font-family":
        if (value !== "") {
          config.fontFamily = value;
        }
        break;
      case "font-size": {
        const size = Number.parseFloat(value);
        if (Number.isFinite(size) && size > 0) {
          config.fontSize = size;
        }
        break;
      }
      case "background": {
        const hex = normalizeHex(value);
        if (hex) {
          config.background = hex;
        }
        break;
      }
      case "foreground": {
        const hex = normalizeHex(value);
        if (hex) {
          config.foreground = hex;
        }
        break;
      }
      case "cursor-color": {
        const hex = normalizeHex(value);
        if (hex) {
          config.cursorColor = hex;
        }
        break;
      }
      case "cursor-text": {
        const hex = normalizeHex(value);
        if (hex) {
          config.cursorText = hex;
        }
        break;
      }
      case "selection-background": {
        const hex = normalizeHex(value);
        if (hex) {
          config.selectionBackground = hex;
        }
        break;
      }
      case "selection-foreground": {
        const hex = normalizeHex(value);
        if (hex) {
          config.selectionForeground = hex;
        }
        break;
      }
      case "background-opacity": {
        const opacity = Number.parseFloat(value);
        if (Number.isFinite(opacity)) {
          config.backgroundOpacity = Math.max(0, Math.min(1, opacity));
        }
        break;
      }
      default:
        // Unknown key: already preserved in raw.
        break;
    }
  }

  return config;
}
